-- HirePilot AI: agent phases 2-7.
-- Master CV, automatic job discovery, email applications through the user's Gmail (approval required),
-- networking contacts, inbox tracking, notifications and follow-ups.
-- Safety rule enforced in the database: the agent can only create DRAFT emails. Only the signed-in user can approve one,
-- and only the server can mark one sent.

-- ===== 1. Profile: master CV and agent preferences =====
alter table public.profiles
  add column master_cv jsonb not null default '{}',
  add column search_prefs jsonb not null default '{}',
  add column min_match int not null default 60 check (min_match between 0 and 100),
  add column follow_up_days int not null default 7 check (follow_up_days between 2 and 60),
  add column daily_send_cap int not null default 15 check (daily_send_cap between 1 and 50),
  add column agent_enabled boolean not null default true,
  add column gmail_email text,            -- display only; the token lives in private.gmail_tokens
  add column last_agent_run_at timestamptz;

-- ===== 2. Jobs found by the agent =====
alter table public.jobs
  add column sector text check (sector in ('UN','IFI','NGO','Government','Corporate','Startup','Other')),
  add column country text,
  add column apply_email text,
  add column how_to_apply text,
  add column dismissed boolean not null default false;
create index on public.jobs(user_id, first_seen_at desc) where not dismissed;

alter table public.applications
  add column channel text not null default 'portal' check (channel in ('portal','email','referral','other')),
  add column gmail_thread_id text,
  add column last_activity_at timestamptz,
  add column follow_ups_sent int not null default 0 check (follow_ups_sent >= 0),
  add column screening_answers text;

-- ===== 3. Networking =====
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  job_id uuid references public.jobs on delete set null,
  name text not null, role text, company text, linkedin_url text, email text,
  kind text not null default 'recruiter' check (kind in ('recruiter','hr','hiring_manager','referral','other')),
  status text not null default 'to_contact' check (status in ('to_contact','messaged','replied','no_reply','not_relevant')),
  note text, message text, last_contacted_at timestamptz, follow_up_on date,
  created_at timestamptz not null default now(),
  constraint linkedin_url_safe check (linkedin_url is null or linkedin_url = '' or linkedin_url ~ '^https://([a-z]{2,3}\.)?linkedin\.com/')
);

-- ===== 4. Inbox tracking (Gmail) =====
create table public.inbox_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  gmail_id text not null, thread_id text, message_id text,
  from_email text, from_name text, subject text, snippet text, received_at timestamptz,
  category text not null default 'other' check (category in ('interview','assessment','offer','rejection','reply','application_update','linkedin','other')),
  summary text, event_at timestamptz,
  application_id uuid references public.applications on delete set null,
  handled boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, gmail_id)
);

-- ===== 5. Outbox: every email the agent prepares waits here for the user's approval =====
create table public.outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('application','follow_up','outreach','reply')),
  application_id uuid references public.applications on delete cascade,
  contact_id uuid references public.contacts on delete set null,
  inbox_id uuid references public.inbox_messages on delete set null,
  to_email text not null check (to_email ~ '^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$'),
  cc text check (cc is null or cc = '' or cc ~ '^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$'),
  subject text not null check (length(subject) between 1 and 300),
  body text not null check (length(body) between 1 and 20000),
  attachments jsonb not null default '[]' check (jsonb_typeof(attachments) = 'array'),  -- [{"path":"<uid>/file.pdf","filename":"CV.pdf"}]
  thread_id text, in_reply_to text,
  status text not null default 'draft' check (status in ('draft','approved','sending','sent','sent_manually','failed','cancelled')),  -- sent_manually: the user sent it from their own mail app (no Gmail connection)
  created_by text not null default 'user' check (created_by in ('user','agent')),
  error text, gmail_message_id text,
  approved_at timestamptz, sent_at timestamptz,
  created_at timestamptz not null default now()
);

create function public.outbox_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  -- The agent (server) may only ever create drafts.
  if tg_op = 'INSERT' and new.created_by = 'agent' and new.status <> 'draft' then
    raise exception 'agent-created emails must start as drafts' using errcode = 'check_violation';
  end if;
  -- Signed-in users approve or cancel; only the server (service role) records sending results.
  if current_user = 'authenticated' and new.status in ('sending','sent','failed')
     and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    raise exception 'only the server can mark an email as sent' using errcode = 'insufficient_privilege';
  end if;
  if current_user = 'authenticated' and tg_op = 'UPDATE' and old.status in ('sending','sent','sent_manually') then
    raise exception 'a sent email cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  -- Approval covers exactly the content that was approved: editing it sends it back to draft.
  if tg_op = 'UPDATE' and old.status = 'approved' and new.status = 'approved'
     and (new.to_email, new.cc, new.subject, new.body, new.attachments) is distinct from (old.to_email, old.cc, old.subject, old.body, old.attachments) then
    new.status := 'draft';
  end if;
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then new.approved_at := now(); end if;
  if new.status = 'draft' then new.approved_at := null; end if;
  return new;
end $$;
create trigger outbox_guard before insert or update on public.outbox for each row execute function public.outbox_guard();

-- ===== 6. Notifications: more kinds, a link to the thing they are about, and de-duplication =====
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in
  ('new_match','follow_up','interview','deadline','reply','assessment','offer','rejection','application_update','outreach','system'));
alter table public.notifications add column ref_table text, add column ref_id uuid, add column dedupe_key text;
create unique index notifications_dedupe on public.notifications(user_id, dedupe_key) where dedupe_key is not null;

-- ===== 7. Gmail tokens: never readable from the browser =====
create schema if not exists private;
revoke all on schema private from public;
create table private.gmail_tokens (
  user_id uuid primary key references auth.users on delete cascade,
  email text, refresh_token text not null, scope text,
  last_sync_at timestamptz, updated_at timestamptz not null default now()
);
alter table private.gmail_tokens enable row level security;  -- no policies: only privileged server code reaches it

-- Server-only accessors (Edge Functions call these with the service-role key). Not executable by browsers.
create function public.gmail_token_get(p_user uuid) returns table (email text, refresh_token text, last_sync_at timestamptz)
  language sql security definer set search_path = '' as $$
  select t.email, t.refresh_token, t.last_sync_at from private.gmail_tokens t where t.user_id = p_user $$;
create function public.gmail_token_set(p_user uuid, p_email text, p_refresh text, p_scope text) returns void
  language sql security definer set search_path = '' as $$
  insert into private.gmail_tokens(user_id, email, refresh_token, scope) values (p_user, p_email, p_refresh, p_scope)
  on conflict (user_id) do update set email = excluded.email, refresh_token = excluded.refresh_token, scope = excluded.scope, updated_at = now() $$;
create function public.gmail_token_touch(p_user uuid) returns void
  language sql security definer set search_path = '' as $$
  update private.gmail_tokens set last_sync_at = now() where user_id = p_user $$;
create function public.gmail_token_delete(p_user uuid) returns void
  language sql security definer set search_path = '' as $$
  delete from private.gmail_tokens where user_id = p_user $$;
-- Postgres grants EXECUTE to PUBLIC by default: take it away, then give it to the server role only.
do $$ declare f text; begin
  foreach f in array array['gmail_token_get(uuid)','gmail_token_set(uuid,text,text,text)','gmail_token_touch(uuid)','gmail_token_delete(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then execute format('grant execute on function public.%s to service_role', f); end if;
  end loop; end $$;

-- ===== 8. Privileges and row-level security for the new tables =====
revoke all on public.contacts, public.inbox_messages, public.outbox from anon;
grant select, insert, update, delete on public.contacts, public.inbox_messages, public.outbox to authenticated;
grant all on public.contacts, public.inbox_messages, public.outbox to service_role;
-- Do not depend on the project's "grant API access to new tables automatically" setting:
-- the server role needs every HirePilot table, and signed-in users need the schema itself.
grant usage on schema public to authenticated, service_role;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
do $$ declare t text; begin
  foreach t in array array['contacts','inbox_messages','outbox'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop; end $$;

create index on public.contacts(user_id, status); create index on public.contacts(job_id);
create index on public.inbox_messages(user_id, received_at desc); create index on public.inbox_messages(application_id);
create index on public.outbox(user_id, status, created_at desc); create index on public.outbox(application_id);
create index on public.outbox(contact_id); create index on public.outbox(inbox_id);
create index on public.applications(user_id, gmail_thread_id) where gmail_thread_id is not null;
