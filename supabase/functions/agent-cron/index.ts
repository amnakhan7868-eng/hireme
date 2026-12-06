// Scheduled agent runs, called by pg_cron (see supabase/cron.sql). Deploy with --no-verify-jwt; protected by CRON_SECRET.
// Body: { "task": "inbox" }  -> read Gmail for replies/interviews (every 30 min)
//       { "task": "daily" }  -> search + score new jobs, follow-ups, deadlines, interview reminders, email digest
// It never sends application emails: those need the user's approval in the Outbox.
import { runFollowUps, runSearch, sendDigest, syncInbox } from "../_shared/agent.ts";
import { safeEqual } from "../_shared/lib.ts";
import { adminClient, env, makeCtx, reply } from "../_shared/server.ts";

const BUDGET_MS = 110_000; // stay under the Edge Function wall-clock limit; unfinished users go first next time

Deno.serve(async (req) => {
  const secret = env("CRON_SECRET");
  if (!secret || !safeEqual(req.headers.get("x-cron-secret") ?? "", secret)) return reply({ error: "Forbidden" }, 403);
  const { task } = await req.json().catch(() => ({}));
  if (!["inbox", "daily"].includes(task)) return reply({ error: "task must be inbox or daily" }, 400);

  const t0 = Date.now(), db = adminClient();
  let q = db.from("profiles").select("id").eq("agent_enabled", true).order("last_agent_run_at", { ascending: true, nullsFirst: true }).limit(500);
  if (task === "inbox") q = q.not("gmail_email", "is", null);
  const { data: users, error } = await q;
  if (error) return reply({ error: error.message }, 500);

  const done: Record<string, unknown>[] = [];
  for (const u of users ?? []) {
    if (Date.now() - t0 > BUDGET_MS) break;
    const c = makeCtx(u.id, db), r: Record<string, unknown> = { user: u.id };
    const step = async (name: string, f: () => Promise<unknown>) => {
      try { r[name] = await f(); } catch (e) {
        r[name] = { error: (e as Error).message };
        await db.from("agent_runs").insert({ user_id: u.id, step: name, status: "failed", payload: { error: (e as Error).message } });
      }
    };
    if (task === "inbox") await step("inbox", () => syncInbox(c));
    else {
      const { count } = await db.from("job_sources").select("id", { count: "exact", head: true }).eq("user_id", u.id).eq("enabled", true);
      if (count) await step("search", () => runSearch(c));
      else await db.from("profiles").update({ last_agent_run_at: new Date().toISOString() }).eq("id", u.id);
      await step("followups", () => runFollowUps(c));
      await step("digest", () => sendDigest(c));
    }
    done.push(r);
  }
  return reply({ task, users: done.length, of: users?.length ?? 0, ms: Date.now() - t0 });
});
