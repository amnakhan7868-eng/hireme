-- Local PostgreSQL test of schema + RLS. Run order: stubs (below), migration, then this block.
-- Each check raises an exception on failure and prints PASS otherwise.

-- ===== stubs: mimic what Supabase already provides (skip on real Supabase) =====
\if :{?stubs}
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
grant usage on schema auth, storage, public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant select, insert, update, delete on storage.objects to authenticated;
grant select on storage.buckets to authenticated;
-- Supabase gives the server role full access to new public tables via default privileges.
grant usage on schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
\else
-- ===== tests =====
insert into auth.users(id,email) values ('aaaaaaaa-0000-0000-0000-000000000001','a@test'),('bbbbbbbb-0000-0000-0000-000000000002','b@test');

do $$ begin
  if (select count(*) from public.profiles where id in ('aaaaaaaa-0000-0000-0000-000000000001','bbbbbbbb-0000-0000-0000-000000000002')) <> 2 then raise exception 'FAIL T1 profile trigger'; end if;
  raise notice 'PASS T1 signup trigger creates a profile row per user'; end $$;

-- helper: act as a user
create function pg_temp.as_user(u uuid) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u::text, true); execute 'set local role authenticated'; end $$;

do $$ declare n int; jid uuid; begin
  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
  insert into public.jobs(user_id,title,company,fingerprint) values (auth.uid(),'Analyst','Acme','analystacme') returning id into jid;
  insert into public.applications(user_id,job_id) values (auth.uid(),jid);
  insert into public.cv_versions(user_id,job_id,content) values (auth.uid(),jid,'cv');
  update public.profiles set full_name='Alice' where id=auth.uid();
  select count(*) into n from public.jobs; if n<>1 then raise exception 'FAIL T2 owner cannot see own job'; end if;
  raise notice 'PASS T2 owner can insert and read own rows (jobs, applications, cv_versions, profile)';
end $$;

do $$ declare n int; begin
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
  select count(*) into n from public.jobs; if n<>0 then raise exception 'FAIL T3 B sees A jobs: %',n; end if;
  select count(*) into n from public.applications; if n<>0 then raise exception 'FAIL T3 applications leak'; end if;
  select count(*) into n from public.cv_versions; if n<>0 then raise exception 'FAIL T3 cv leak'; end if;
  select count(*) into n from public.profiles where id='aaaaaaaa-0000-0000-0000-000000000001'; if n<>0 then raise exception 'FAIL T3 profile leak'; end if;
  raise notice 'PASS T3 user B cannot read any of user A''s rows';
end $$;

do $$ declare n int; begin
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
  update public.jobs set title='hacked'; get diagnostics n = row_count; if n<>0 then raise exception 'FAIL T4 update'; end if;
  delete from public.jobs; get diagnostics n = row_count; if n<>0 then raise exception 'FAIL T4 delete'; end if;
  update public.profiles set full_name='hacked' where id='aaaaaaaa-0000-0000-0000-000000000001'; get diagnostics n = row_count; if n<>0 then raise exception 'FAIL T4 profile update'; end if;
  raise notice 'PASS T4 user B cannot update or delete user A''s rows';
end $$;

do $$ begin
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
  begin insert into public.jobs(user_id,title,fingerprint) values ('aaaaaaaa-0000-0000-0000-000000000001','x','x'); raise exception 'FAIL T5 spoofed insert allowed';
  exception when insufficient_privilege then raise notice 'PASS T5 inserting a row owned by another user is rejected by RLS'; end;
end $$;

do $$ begin
  set local role anon;
  begin perform count(*) from public.jobs; raise exception 'FAIL T6 anon can read';
  exception when insufficient_privilege then raise notice 'PASS T6 signed-out (anon) role has no table access'; end;
end $$;

do $$ declare n int; begin
  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
  insert into storage.objects(bucket_id,name) values ('cvs','aaaaaaaa-0000-0000-0000-000000000001/cv.pdf');
  begin insert into storage.objects(bucket_id,name) values ('cvs','bbbbbbbb-0000-0000-0000-000000000002/evil.pdf'); raise exception 'FAIL T7 wrote into other folder';
  exception when insufficient_privilege then null; end;
  begin insert into storage.objects(bucket_id,name) values ('cvs','loose.pdf'); raise exception 'FAIL T7 wrote to bucket root';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS T7 storage: user can write only inside own folder';
end $$;

do $$ declare n int; begin
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
  select count(*) into n from storage.objects; if n<>0 then raise exception 'FAIL T8 B sees A files'; end if;
  delete from storage.objects; get diagnostics n = row_count; if n<>0 then raise exception 'FAIL T8 B deleted A file'; end if;
  raise notice 'PASS T8 storage: user B cannot list or delete user A''s CV files';
end $$;

do $$ begin
  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
  begin insert into public.documents(user_id,storage_path) values (auth.uid(),'bbbbbbbb-0000-0000-0000-000000000002/x.pdf'); raise exception 'FAIL T9 path check';
  exception when check_violation then raise notice 'PASS T9 documents row must point into the owner''s own storage folder'; end;
end $$;

do $$ begin
  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
  begin insert into public.jobs(user_id,title,fingerprint) values (auth.uid(),'Analyst','analystacme'); raise exception 'FAIL T10 dup allowed';
  exception when unique_violation then raise notice 'PASS T10 duplicate vacancy (same fingerprint) rejected for the same user'; end;
end $$;

do $$ begin
  perform pg_temp.as_user('bbbbbbbb-0000-0000-0000-000000000002');
  insert into public.jobs(user_id,title,fingerprint) values (auth.uid(),'Analyst','analystacme');
  raise notice 'PASS T11 same vacancy is allowed for a different user';
end $$;

do $$ declare n int; begin
  perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
  insert into public.ai_usage default values;
  begin delete from public.ai_usage; raise exception 'FAIL T12 usage deletable';
  exception when insufficient_privilege then raise notice 'PASS T12 ai_usage is append-only for users (rate limit cannot be reset)'; end;
end $$;

do $$ begin
  begin perform pg_temp.as_user('aaaaaaaa-0000-0000-0000-000000000001');
    insert into public.applications(user_id,job_id,status) values (auth.uid(),(select id from public.jobs limit 1),'Bogus'); raise exception 'FAIL T13 status check';
  exception when check_violation or unique_violation then raise notice 'PASS T13 invalid application status / second application for one job rejected'; end;
end $$;

reset role;
delete from auth.users where id='aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin
  if exists(select 1 from public.jobs where user_id='aaaaaaaa-0000-0000-0000-000000000001')
   or exists(select 1 from public.profiles where id='aaaaaaaa-0000-0000-0000-000000000001')
   or exists(select 1 from public.cv_versions where user_id='aaaaaaaa-0000-0000-0000-000000000001') then raise exception 'FAIL T14 cascade'; end if;
  raise notice 'PASS T14 deleting an account cascades to all of its rows';
end $$;
\endif
