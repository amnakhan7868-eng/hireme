-- Schedules the agent. Do NOT put secrets in this file (it is committed).
-- `npm run deploy` writes supabase/cron.local.sql (git-ignored) with your project URL and CRON_SECRET filled in:
-- run THAT file once in the Supabase SQL Editor. Secrets are kept in Supabase Vault, not in the job definition.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co/functions/v1/agent-cron', 'hirepilot_cron_url');
select vault.create_secret('PASTE-THE-SAME-CRON_SECRET-YOU-SET-WITH-supabase-secrets', 'hirepilot_cron_secret');

create or replace function public.hirepilot_cron(task text) returns void language sql security definer set search_path = '' as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'hirepilot_cron_url'),
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'hirepilot_cron_secret')),
    body := jsonb_build_object('task', task),
    timeout_milliseconds := 5000);
$$;
revoke all on function public.hirepilot_cron(text) from public, anon, authenticated;

-- Inbox: every 30 minutes. Daily run: 01:00 UTC = 06:00 Pakistan time (search, follow-ups, reminders, digest).
select cron.schedule('hirepilot-inbox', '*/30 * * * *', $$ select public.hirepilot_cron('inbox') $$);
select cron.schedule('hirepilot-daily', '0 1 * * *', $$ select public.hirepilot_cron('daily') $$);

-- To check: select * from cron.job_run_details order by start_time desc limit 10;
-- To stop:  select cron.unschedule('hirepilot-inbox'); select cron.unschedule('hirepilot-daily');
