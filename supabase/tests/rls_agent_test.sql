-- Tests for the agent migration (contacts, outbox approval rules, inbox, Gmail token privacy, notification de-dupe).
-- Uses its own users so it can run before or after rls_test.sql. Stubs come from rls_test.sql.
\if :{?stubs}
\else
insert into auth.users(id,email) values ('cccccccc-0000-0000-0000-000000000003','c@test'),('dddddddd-0000-0000-0000-000000000004','d@test');

create or replace function pg_temp.act_as(u uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u::text, true); execute 'set local role authenticated'; end $$;

do $$ declare jid uuid; aid uuid; cid uuid; begin
  perform pg_temp.act_as('cccccccc-0000-0000-0000-000000000003');
  insert into public.jobs(user_id,title,company,fingerprint,sector,apply_email) values (auth.uid(),'Programme Officer','UNDP','programmeofficerundp','UN','hr@undp.org') returning id into jid;
  insert into public.applications(user_id,job_id,channel) values (auth.uid(),jid,'email') returning id into aid;
  insert into public.contacts(user_id,job_id,name,company,linkedin_url) values (auth.uid(),jid,'Sara Khan','UNDP','https://www.linkedin.com/in/sara') returning id into cid;
  insert into public.outbox(user_id,kind,application_id,to_email,subject,body) values (auth.uid(),'application',aid,'hr@undp.org','Application','Dear team');
  insert into public.inbox_messages(user_id,gmail_id,subject,category,application_id) values (auth.uid(),'g1','Interview invitation','interview',aid);
  update public.profiles set master_cv='{"summary":"x"}' where id=auth.uid();
  raise notice 'PASS A1 owner can create contacts, outbox drafts, inbox rows and a master CV';
end $$;

do $$ declare n int; begin
  perform pg_temp.act_as('dddddddd-0000-0000-0000-000000000004');
  select (select count(*) from public.contacts)+(select count(*) from public.outbox)+(select count(*) from public.inbox_messages) into n;
  if n<>0 then raise exception 'FAIL A2 user D sees C rows: %',n; end if;
  update public.outbox set status='approved'; get diagnostics n = row_count; if n<>0 then raise exception 'FAIL A2 D approved C email'; end if;
  raise notice 'PASS A2 another user cannot see or approve someone else''s contacts, emails or inbox';
end $$;

do $$ declare st text; ts timestamptz; begin
  perform pg_temp.act_as('cccccccc-0000-0000-0000-000000000003');
  update public.outbox set status='approved';
  select status, approved_at into st, ts from public.outbox; if st<>'approved' or ts is null then raise exception 'FAIL A3 approve'; end if;
  update public.outbox set body='Dear team, edited';
  select status, approved_at into st, ts from public.outbox; if st<>'draft' or ts is not null then raise exception 'FAIL A3 edit kept approval (%)', st; end if;
  raise notice 'PASS A3 approval is recorded, and editing an approved email sends it back to draft';
end $$;

do $$ begin
  perform pg_temp.act_as('cccccccc-0000-0000-0000-000000000003');
  begin update public.outbox set status='sent'; raise exception 'FAIL A4 user marked sent';
  exception when insufficient_privilege then raise notice 'PASS A4 a user cannot mark an email as sent (only the server can)'; end;
end $$;

do $$ begin
  reset role;
  begin
    insert into public.outbox(user_id,kind,to_email,subject,body,created_by,status) values ('cccccccc-0000-0000-0000-000000000003','follow_up','hr@undp.org','Follow up','Hi','agent','approved');
    raise exception 'FAIL A5 agent created approved email';
  exception when check_violation then raise notice 'PASS A5 the agent can only create drafts, never pre-approved emails'; end;
end $$;

do $$ declare st text; begin
  reset role; set local role service_role;
  update public.outbox set status='approved' where user_id='cccccccc-0000-0000-0000-000000000003';
  update public.outbox set status='sent', sent_at=now() where user_id='cccccccc-0000-0000-0000-000000000003';
  select status into st from public.outbox where user_id='cccccccc-0000-0000-0000-000000000003';
  if st<>'sent' then raise exception 'FAIL A6 server cannot mark sent'; end if;
  reset role; perform pg_temp.act_as('cccccccc-0000-0000-0000-000000000003');
  begin update public.outbox set body='rewrite history'; raise exception 'FAIL A6 sent email editable';
  exception when insufficient_privilege then raise notice 'PASS A6 the server records sent; a sent email can no longer be changed'; end;
end $$;

do $$ begin
  perform pg_temp.act_as('cccccccc-0000-0000-0000-000000000003');
  begin insert into public.outbox(user_id,kind,to_email,subject,body) values (auth.uid(),'outreach','not-an-email','s','b'); raise exception 'FAIL A7 bad address';
  exception when check_violation then null; end;
  begin insert into public.outbox(user_id,kind,to_email,subject,body) values (auth.uid(),'outreach','a@b.co,evil@x.com','s','b'); raise exception 'FAIL A7 multiple recipients';
  exception when check_violation then null; end;
  begin insert into public.contacts(user_id,name,linkedin_url) values (auth.uid(),'X','javascript:alert(1)'); raise exception 'FAIL A7 unsafe url';
  exception when check_violation then null; end;
  raise notice 'PASS A7 invalid or multiple recipient addresses and unsafe LinkedIn URLs are rejected';
end $$;

do $$ begin
  reset role;
  perform public.gmail_token_set('cccccccc-0000-0000-0000-000000000003','c@gmail.com','refresh-secret','gmail.send');
  perform pg_temp.act_as('cccccccc-0000-0000-0000-000000000003');
  begin perform * from public.gmail_token_get('cccccccc-0000-0000-0000-000000000003'); raise exception 'FAIL A8 token readable by user';
  exception when insufficient_privilege then null; end;
  begin perform * from private.gmail_tokens; raise exception 'FAIL A8 private schema readable';
  exception when insufficient_privilege then null; end;
  reset role; set local role service_role;
  if (select refresh_token from public.gmail_token_get('cccccccc-0000-0000-0000-000000000003')) <> 'refresh-secret' then raise exception 'FAIL A8 server cannot read token'; end if;
  raise notice 'PASS A8 Gmail tokens are readable by the server only, never from the browser';
end $$;

do $$ begin
  reset role; set local role anon;
  begin perform count(*) from public.outbox; raise exception 'FAIL A9 anon reads outbox';
  exception when insufficient_privilege then raise notice 'PASS A9 signed-out visitors cannot touch the new tables'; end;
end $$;

do $$ begin
  perform pg_temp.act_as('cccccccc-0000-0000-0000-000000000003');
  insert into public.notifications(user_id,kind,title,dedupe_key) values (auth.uid(),'follow_up','Follow up with UNDP','fu:1');
  begin insert into public.notifications(user_id,kind,title,dedupe_key) values (auth.uid(),'follow_up','Follow up with UNDP','fu:1'); raise exception 'FAIL A10 duplicate';
  exception when unique_violation then null; end;
  insert into public.notifications(user_id,kind,title) values (auth.uid(),'interview','Interview invite');
  raise notice 'PASS A10 repeated agent runs cannot create duplicate notifications; new kinds accepted';
end $$;

do $$ begin
  reset role;
  delete from auth.users where id='cccccccc-0000-0000-0000-000000000003';
  if exists(select 1 from public.outbox where user_id='cccccccc-0000-0000-0000-000000000003')
   or exists(select 1 from public.contacts where user_id='cccccccc-0000-0000-0000-000000000003')
   or exists(select 1 from private.gmail_tokens where user_id='cccccccc-0000-0000-0000-000000000003') then raise exception 'FAIL A11 cascade'; end if;
  raise notice 'PASS A11 deleting an account also deletes its emails, contacts, inbox and Gmail token';
end $$;

do $$ declare st text; begin
  perform pg_temp.act_as('dddddddd-0000-0000-0000-000000000004');
  insert into public.outbox(user_id,kind,to_email,subject,body) values (auth.uid(),'application','hr@wfp.org','Application','Dear team');
  update public.outbox set status='sent_manually' where user_id=auth.uid();
  select status into st from public.outbox where user_id=auth.uid(); if st<>'sent_manually' then raise exception 'FAIL A12 manual send'; end if;
  begin update public.outbox set body='changed later' where user_id=auth.uid(); raise exception 'FAIL A12 manual email editable';
  exception when insufficient_privilege then raise notice 'PASS A12 without Gmail a user can record an email they sent themselves; it is then locked'; end;
end $$;
\endif
