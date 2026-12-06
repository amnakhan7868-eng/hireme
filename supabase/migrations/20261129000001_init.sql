-- HirePilot AI: Phase 1 schema (v2, revised). Runs on Supabase (auth + storage schemas already exist).
-- Changes from the draft: profile auto-creation trigger, text columns matching the UI, circular-FK ordering fixed,
-- one application per job, CV bucket size/type limits, path-ownership check on documents, AI usage table for rate limiting,
-- explicit grants (anon gets nothing), (select auth.uid()) policies for performance, FK indexes.

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  full_name text, designation text, experience text, target_titles text, industries text, locations text,
  salary_range text, skills text, certifications text, linkedin_url text, career_goals text,
  cv_text text, parsed_summary text, growth_plan text,
  notify_email boolean not null default true,
  alert_frequency text not null default 'off' check (alert_frequency in ('off','daily','weekly')),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  storage_path text not null, filename text, mime text, extracted_text text,
  is_primary boolean not null default false, created_at timestamptz not null default now(),
  constraint path_in_own_folder check (storage_path like user_id::text || '/%')
);
create unique index one_primary_doc on public.documents(user_id) where is_primary;

create table public.job_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  provider text not null, enabled boolean not null default true, config jsonb not null default '{}',
  last_run_at timestamptz, unique (user_id, provider)
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  source text not null default 'manual', external_id text,
  title text not null, company text, location text, description text, url text, salary_text text,
  posted_at timestamptz, deadline date,
  fingerprint text not null, expired boolean not null default false, is_new boolean not null default true,
  first_seen_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
  score int check (score between 0 and 100), why text, missing text[] not null default '{}',
  ats_score int check (ats_score between 0 and 100), ats_report text, prep_plan text,
  unique (user_id, fingerprint)
);

create table public.cv_versions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  job_id uuid not null references public.jobs on delete cascade,
  content text not null, created_at timestamptz not null default now()
);
create table public.cover_letters (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  job_id uuid not null references public.jobs on delete cascade,
  style text, content text not null, created_at timestamptz not null default now()
);

create table public.applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  job_id uuid not null unique references public.jobs on delete cascade,
  status text not null default 'Interested' check (status in ('Interested','To Apply','Applied','Assessment','Interview Scheduled','Interview Completed','Offer Received','Rejected')),
  applied_on date, interview_on date, follow_up_on date, notes text default '',
  cv_version_id uuid references public.cv_versions on delete set null,
  cover_letter_id uuid references public.cover_letters on delete set null,
  created_at timestamptz not null default now()
);

create table public.linkedin_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  original text, improved jsonb not null default '{}', score int check (score between 0 and 100),
  created_at timestamptz not null default now()
);
create table public.interview_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  job_id uuid references public.jobs on delete set null,
  transcript jsonb not null default '[]', overall_score int check (overall_score between 0 and 100), feedback text,
  created_at timestamptz not null default now()
);
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('new_match','follow_up','interview','deadline')),
  title text, body text, read boolean not null default false, emailed_at timestamptz, due_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  step text not null, status text not null default 'pending_approval' check (status in ('pending_approval','approved','rejected','done','failed')),
  payload jsonb not null default '{}', created_at timestamptz not null default now()
);
create table public.ai_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users on delete cascade default auth.uid(),
  created_at timestamptz not null default now()
);

create index on public.documents(user_id); create index on public.job_sources(user_id);
create index on public.jobs(user_id, score desc); create index on public.cv_versions(user_id, job_id, created_at desc);
create index on public.cover_letters(user_id, job_id, created_at desc); create index on public.applications(user_id, status);
create index on public.linkedin_reviews(user_id, created_at desc); create index on public.interview_sessions(user_id, created_at desc);
create index on public.notifications(user_id, read, due_at); create index on public.agent_runs(user_id);
create index on public.ai_usage(user_id, created_at desc);

-- Profile auto-creation and updated_at
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin insert into public.profiles(id) values (new.id) on conflict do nothing; return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();
create function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();

-- Privileges: signed-out visitors get nothing; signed-in users are further limited by RLS.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke update, delete on public.ai_usage from authenticated;   -- usage log is append-only for users
grant usage, select on all sequences in schema public to authenticated;

-- Row-level security
alter table public.profiles enable row level security;
create policy "own profile" on public.profiles for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
do $$ declare t text; begin
  foreach t in array array['documents','job_sources','jobs','cv_versions','cover_letters','applications','linkedin_reviews','interview_sessions','notifications','agent_runs','ai_usage'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop; end $$;

-- Private CV storage: 10 MB, PDF/DOCX/TXT/MD only, files must sit in a folder named after the user's id.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cvs','cvs',false,10485760, array['application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/plain','text/markdown'])
on conflict (id) do update set public=false, file_size_limit=excluded.file_size_limit, allowed_mime_types=excluded.allowed_mime_types;
create policy "own cv files" on storage.objects for all to authenticated
  using (bucket_id = 'cvs' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'cvs' and (storage.foldername(name))[1] = (select auth.uid())::text);
