// deno-lint-ignore-file require-await -- mocks must return promises even when they compute synchronously
// End-to-end tests of the agent against an in-memory fake of supabase-js plus mocked job boards, Gmail and AI.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import { type Ctx, gmailAccess, runFollowUps, runSearch, sendOutbox, syncInbox } from "./agent.ts";
import { b64url, fromB64url } from "./lib.ts";

// ---------------- fake supabase-js ----------------
type Row = Record<string, any>;
const UNIQUE: Record<string, string[][]> = { jobs: [["user_id", "fingerprint"]], notifications: [["user_id", "dedupe_key"]], inbox_messages: [["user_id", "gmail_id"]], applications: [["job_id"]] };
class FakeDb {
  t: Record<string, Row[]> = {}; tokens: Row[] = []; files: Record<string, Uint8Array<ArrayBuffer>> = {};
  rows(n: string) { return (this.t[n] ??= []); }
  from(n: string) { return new Q(this, n); }
  rpc(name: string, a: Row) {
    if (name === "gmail_token_get") return Promise.resolve({ data: this.tokens.filter((x) => x.user_id === a.p_user), error: null });
    if (name === "gmail_token_touch") { this.tokens.forEach((x) => x.user_id === a.p_user && (x.last_sync_at = new Date().toISOString())); return Promise.resolve({ data: null, error: null }); }
    throw new Error("rpc " + name);
  }
  storage = { from: (_b: string) => ({ download: (p: string) => Promise.resolve(this.files[p] ? { data: new Blob([this.files[p]]), error: null } : { data: null, error: { message: "not found" } }) }) };
}
class Q {
  op = "select"; f: ((r: Row) => boolean)[] = []; payload: any; opts: any = {}; ret = false; one: "" | "maybe" | "one" = ""; count = false; head = false; lim = Infinity;
  constructor(private db: FakeDb, private n: string) {}
  select(_c?: string, o?: { count?: string; head?: boolean }) { if (this.op === "select") { this.count = !!o?.count; this.head = !!o?.head; } else this.ret = true; return this; }
  insert(r: Row | Row[]) { this.op = "insert"; this.payload = [r].flat(); return this; }
  upsert(r: Row | Row[], o: Row) { this.op = "upsert"; this.payload = [r].flat(); this.opts = o; return this; }
  update(p: Row) { this.op = "update"; this.payload = p; return this; }
  delete() { this.op = "delete"; return this; }
  eq(c: string, v: unknown) { this.f.push((r) => r[c] === v); return this; }
  in(c: string, v: unknown[]) { this.f.push((r) => v.includes(r[c])); return this; }
  lt(c: string, v: any) { this.f.push((r) => r[c] != null && r[c] < v); return this; }
  lte(c: string, v: any) { this.f.push((r) => r[c] != null && r[c] <= v); return this; }
  gte(c: string, v: any) { this.f.push((r) => r[c] != null && r[c] >= v); return this; }
  is(c: string, v: unknown) { this.f.push((r) => (r[c] ?? null) === v); return this; }
  not(c: string, _op: string, v: unknown) { this.f.push((r) => (r[c] ?? null) !== v); return this; }
  order() { return this; }
  limit(n: number) { this.lim = n; return this; }
  maybeSingle() { this.one = "maybe"; return this; }
  single() { this.one = "one"; return this; }
  private dup(r: Row) { return (UNIQUE[this.n] ?? []).some((k) => k.every((c) => r[c] != null) && this.db.rows(this.n).some((x) => k.every((c) => x[c] === r[c]))); }
  private run(): { data: any; error: any; count?: number } {
    const T = this.db.rows(this.n), match = T.filter((r) => this.f.every((f) => f(r)));
    let out: Row[] = [];
    if (this.op === "select") { if (this.count) return { data: this.head ? null : match, error: null, count: match.length }; out = match.slice(0, this.lim); }
    else if (this.op === "insert" || this.op === "upsert") {
      for (const r of this.payload) {
        const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...r };
        if (this.dup(row)) { if (this.op === "upsert" && this.opts.ignoreDuplicates) continue; return { data: null, error: { code: "23505", message: "duplicate" } }; }
        T.push(row); out.push(row);
      }
    } else if (this.op === "update") { match.forEach((r) => Object.assign(r, this.payload)); out = match; }
    else { this.db.t[this.n] = T.filter((r) => !match.includes(r)); }
    if (this.op !== "select" && !this.ret) return { data: null, error: null };
    if (this.one) return out.length ? { data: out[0], error: null } : this.one === "one" ? { data: null, error: { message: "no rows" } } : { data: null, error: null };
    return { data: out, error: null };
  }
  then(res: (v: any) => void, rej?: (e: unknown) => void) { try { res(this.run()); } catch (e) { rej?.(e); } }
}

// ---------------- mocked network ----------------
type Route = [RegExp, (url: string, init?: RequestInit) => unknown];
const calls: { url: string; body?: string }[] = [];
const mockFetch = (routes: Route[]): typeof fetch => (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input); calls.push({ url, body: init?.body as string });
  for (const [re, h] of routes) if (re.test(url)) { const b = h(url, init); return new Response(typeof b === "string" ? b : JSON.stringify(b), { status: 200 }); }
  return new Response("not found", { status: 404 });
}) as typeof fetch;

const UID = "u-1", TODAY = "2026-12-01";
function ctx(db: FakeDb, routes: Route[], ai: Ctx["ai"] = async () => ({ results: [] }), refresh: Ctx["refreshGoogle"] = async () => ({ access_token: "AT" })): Ctx {
  return { db, uid: UID, fetch: mockFetch(routes), env: (k) => (k === "APP_URL" ? "https://app.test" : ""), today: TODAY, ai, refreshGoogle: refresh };
}
function seedProfile(db: FakeDb, extra: Row = {}) {
  db.rows("profiles").push({ id: UID, full_name: "Amina Raza", target_titles: "Monitoring and Evaluation, Programme Officer", cv_text: "M&E Officer at NRSP 2019-2026. Led household surveys across Punjab, trained 40 enumerators, Power BI dashboards, STATA, KoBoToolbox. MSc Economics.", min_match: 60, follow_up_days: 7, daily_send_cap: 2, notify_email: true, alert_frequency: "daily", search_prefs: { locations: ["pakistan", "islamabad"], remote_ok: true }, ...extra });
}

// ---------------- tests ----------------
const FEED = `<rss><channel><title>Mustakbil</title>
<item><title>Monitoring and Evaluation Officer</title><link>https://m.com/j/1</link><company>Save the Children</company><city>Islamabad</city><country>Pakistan</country><description>Send CV to jobs@savethechildren.org.pk by 10 Dec.</description></item>
<item><title>Monitoring and Evaluation Officer</title><link>https://m.com/j/1b</link><company>Save the Children</company><city>Islamabad</city><country>Pakistan</country></item>
<item><title>Sales Executive</title><link>https://m.com/j/2</link><company>Engro</company><city>Karachi</city><country>Pakistan</country></item>
</channel></rss>`;
const GH = { jobs: [{ id: 7, title: "Programme Officer, Climate", company_name: "Acme Energy", absolute_url: "https://boards.greenhouse.io/acme/jobs/7", location: { name: "Remote" }, content: "&lt;p&gt;Lead programme delivery&lt;/p&gt;", first_published: "2026-11-28T00:00:00Z" }] };

Deno.test("search: fetches all sources, filters, de-duplicates, classifies, scores and notifies", async () => {
  const db = new FakeDb(); seedProfile(db);
  db.rows("job_sources").push({ id: "s1", user_id: UID, provider: "rss", enabled: true, config: { feeds: [{ url: "https://rss.mustakbil.com/jobs-rss?c=162" }] } },
    { id: "s2", user_id: UID, provider: "greenhouse", enabled: true, config: { boards: "acme" } }, { id: "s3", user_id: UID, provider: "lever", enabled: false, config: {} });
  const ai = async (p: string) => ({ results: [...p.matchAll(/\[(\d)\] (.+?) at/g)].map((m) => ({ i: Number(m[1]), score: m[2].startsWith("Monitoring") ? 82 : 55, why: "fit", missing: ["Arabic"] })) });
  const c = ctx(db, [[/mustakbil/, () => FEED], [/greenhouse/, () => GH]], ai);
  const r = await runSearch(c);
  assertEquals(r.found, 4);
  assertEquals(r.added, 2, "sales job filtered out, duplicate vacancy collapsed");
  const jobs = db.rows("jobs");
  const me = jobs.find((j) => j.title.startsWith("Monitoring"))!;
  assertEquals([me.sector, me.apply_email, me.location, me.score], ["NGO", "jobs@savethechildren.org.pk", "Islamabad, Pakistan", 82]);
  assertEquals(jobs.find((j) => j.company === "Acme Energy")!.description, "Lead programme delivery");
  assertEquals(db.rows("applications").length, 2);
  const n = db.rows("notifications");
  assertEquals(n.length, 1);
  assert(n[0].title.startsWith("1 new job") && n[0].body.includes("82%"));
  assert(!calls.some((x) => /lever/.test(x.url)), "disabled sources are not called");
  const again = await runSearch(c);
  assertEquals(again.added, 0, "second run adds nothing new");
});

Deno.test("search: one failing source is reported while the others still run", async () => {
  const db = new FakeDb(); seedProfile(db);
  db.rows("job_sources").push({ id: "s1", user_id: UID, provider: "rss", enabled: true, config: { feeds: [{ url: "https://down.example.org/feed" }] } },
    { id: "s2", user_id: UID, provider: "greenhouse", enabled: true, config: { boards: "acme" } },
    { id: "s3", user_id: UID, provider: "rss", enabled: true, config: { feeds: [{ url: "http://169.254.169.254/latest" }] } });
  const r = await runSearch(ctx(db, [[/greenhouse/, () => GH]]));
  assertEquals(r.added, 1);
  assert(String((r.sources[0] as Row).error).includes("404"));
  assert(String((r.sources[2] as Row).error).includes("https"), "internal / plain-http URLs are refused");
});

function seedApplication(db: FakeDb, o: Row = {}) {
  db.rows("jobs").push({ id: "j1", user_id: UID, title: "M&E Officer", company: "Save the Children", apply_email: "jobs@savethechildren.org.pk", url: "https://m.com/j/1", deadline: "2026-12-03", score: 80, dismissed: false });
  db.rows("applications").push({ id: "a1", user_id: UID, job_id: "j1", status: "To Apply", notes: "", follow_ups_sent: 0, applied_on: null, gmail_thread_id: null, ...o });
}
const gmailRoutes = (sent: Row[]): Route[] => [[/messages\/send/, (_u, i) => { sent.push(JSON.parse(String(i!.body))); return { id: "m-" + sent.length, threadId: "T-1" }; }]];

Deno.test("send: only approved emails go out, exactly once, with attachments; application is updated", async () => {
  const db = new FakeDb(); seedProfile(db); seedApplication(db);
  db.tokens.push({ user_id: UID, email: "amina@gmail.com", refresh_token: "R", last_sync_at: null });
  db.files[`${UID}/cv.pdf`] = new Uint8Array([37, 80, 68, 70]);
  db.rows("outbox").push({ id: "o1", user_id: UID, kind: "application", application_id: "a1", to_email: "jobs@savethechildren.org.pk", subject: "Application: M&E Officer", body: "Dear team", attachments: [{ path: `${UID}/cv.pdf`, filename: "Amina_Raza_CV.pdf" }], status: "draft" });
  const sent: Row[] = [];
  const c = ctx(db, gmailRoutes(sent));
  await assertRejects(() => sendOutbox(c, "o1"), Error, "not approved");
  assertEquals(sent.length, 0, "a draft is never sent");
  db.rows("outbox")[0].status = "approved";
  await sendOutbox(c, "o1");
  assertEquals(sent.length, 1);
  const raw = fromB64url(sent[0].raw);
  assert(raw.includes("To: jobs@savethechildren.org.pk") && raw.includes("From: amina@gmail.com") && raw.includes('filename="Amina_Raza_CV.pdf"') && raw.includes("JVBERg=="));
  const o = db.rows("outbox")[0], a = db.rows("applications")[0];
  assertEquals([o.status, o.thread_id], ["sent", "T-1"]);
  assertEquals([a.status, a.channel, a.applied_on, a.follow_up_on, a.gmail_thread_id], ["Applied", "email", TODAY, "2026-12-08", "T-1"]);
  await assertRejects(() => sendOutbox(c, "o1"), Error, "already sent");
  assertEquals(sent.length, 1, "double click does not send twice");
});

Deno.test("send: refuses other users' files and the daily cap; needs Gmail", async () => {
  const db = new FakeDb(); seedProfile(db); seedApplication(db);
  const sent: Row[] = [];
  db.rows("outbox").push({ id: "o1", user_id: UID, kind: "outreach", to_email: "hr@x.org", subject: "s", body: "b", attachments: [{ path: "someone-else/cv.pdf" }], status: "approved" });
  await assertRejects(() => sendOutbox(ctx(db, gmailRoutes(sent)), "o1"), Error, "Connect Gmail");
  db.tokens.push({ user_id: UID, email: "amina@gmail.com", refresh_token: "R" });
  await assertRejects(() => sendOutbox(ctx(db, gmailRoutes(sent)), "o1"), Error, "not one of your files");
  assertEquals(db.rows("outbox")[0].status, "failed");
  db.rows("outbox").push({ id: "x1", user_id: UID, status: "sent", sent_at: TODAY + "T05:00:00Z" }, { id: "x2", user_id: UID, status: "sent", sent_at: TODAY + "T06:00:00Z" });
  db.rows("outbox")[0].status = "approved";
  await assertRejects(() => sendOutbox(ctx(db, gmailRoutes(sent)), "o1"), Error, "Daily sending limit");
  assertEquals(sent.length, 0);
});

const gmsg = (id: string, thread: string, from: string, subject: string, body: string) => ({
  id, threadId: thread, internalDate: String(Date.parse("2026-11-30T09:00:00Z")),
  payload: { mimeType: "text/plain", headers: [{ name: "From", value: from }, { name: "Subject", value: subject }, { name: "Message-ID", value: `<${id}@mail>` }], body: { data: b64url(body) } },
});
Deno.test("inbox: matches replies to applications, advances status, notifies, ignores personal mail, no duplicates", async () => {
  const db = new FakeDb(); seedProfile(db); seedApplication(db, { status: "Applied", applied_on: "2026-11-20", gmail_thread_id: "T-1" });
  db.rows("jobs").push({ id: "j2", user_id: UID, title: "Data Analyst", company: "Systems Limited", url: "https://careers.systemsltd.com/1" });
  db.rows("applications").push({ id: "a2", user_id: UID, job_id: "j2", status: "Applied", notes: "" });
  db.rows("contacts").push({ id: "k1", user_id: UID, name: "Sara Khan", email: "sara@unicef.org", status: "messaged" });
  db.tokens.push({ user_id: UID, email: "amina@gmail.com", refresh_token: "R", last_sync_at: null });
  const M: Row = {
    g1: gmsg("g1", "T-1", '"Save the Children HR" <hr@savethechildren.org.pk>', "Re: Application: M&E Officer", "We would like to invite you to an interview on 4 December at 10:00."),
    g2: gmsg("g2", "T-9", "Mum <mum@gmail.com>", "Dinner Sunday?", "Come home early"),
    g3: gmsg("g3", "T-8", "Talent <talent@systemsltd.com>", "Your application", "Unfortunately we will not be moving forward."),
    g4: gmsg("g4", "T-7", "Sara Khan <sara@unicef.org>", "Re: Hello", "Happy to chat next week."),
  };
  const ai = async (p: string) => ({ results: [...p.matchAll(/\[(\d)\] FROM: [^<]*<([^>]+)>/g)].map((m) => ({
    i: Number(m[1]), job_related: true,
    category: m[2].startsWith("hr@") ? "interview" : m[2].startsWith("talent@") ? "rejection" : "reply",
    summary: "summary " + m[2], event_at: m[2].startsWith("hr@") ? "2026-12-04T10:00:00+05:00" : null,
  })) });
  const c = ctx(db, [[/messages\?/, () => ({ messages: Object.keys(M).map((id) => ({ id })) })], [/messages\/(g\d)/, (u) => M[u.match(/messages\/(g\d)/)![1]]]], ai);
  const r = await syncInbox(c) as Record<string, number>;
  assertEquals(r.stored, 3, "personal email is skipped and never stored");
  assert(!db.rows("inbox_messages").some((m) => m.from_email === "mum@gmail.com"));
  const [a1, a2] = db.rows("applications");
  assertEquals([a1.status, a1.interview_on], ["Interview Scheduled", "2026-12-04"]);
  assert(a1.notes.includes("interview: summary hr@"));
  assertEquals(a2.status, "Rejected");
  assertEquals(db.rows("contacts")[0].status, "replied");
  const kinds = db.rows("notifications").map((n) => n.kind).sort();
  assertEquals(kinds, ["interview", "rejection", "reply"]);
  assert(db.tokens[0].last_sync_at, "sync time recorded");
  await syncInbox(c);
  assertEquals(db.rows("inbox_messages").length, 3, "re-sync adds nothing");
  assertEquals(db.rows("notifications").length, 3);
});

Deno.test("inbox: AI outage falls back to keyword rules", async () => {
  const db = new FakeDb(); seedProfile(db); seedApplication(db, { status: "Applied", gmail_thread_id: "T-1" });
  db.tokens.push({ user_id: UID, email: "amina@gmail.com", refresh_token: "R" });
  const c = ctx(db, [[/messages\?/, () => ({ messages: [{ id: "g1" }] })], [/messages\/g1/, () => gmsg("g1", "T-1", "hr@savethechildren.org.pk", "Next steps", "Please complete the online written test by Friday.")]], async () => { throw new Error("AI down"); });
  await syncInbox(c);
  assertEquals(db.rows("applications")[0].status, "Assessment");
});

Deno.test("follow-ups: drafts (never sends) an email chaser once, reminds for portal applications, deadlines and interviews", async () => {
  const db = new FakeDb(); seedProfile(db);
  seedApplication(db, { status: "Applied", applied_on: "2026-11-23", gmail_thread_id: "T-1" });
  db.rows("jobs").push({ id: "j2", user_id: UID, title: "Analyst", company: "UNDP", apply_email: null, dismissed: false }, { id: "j3", user_id: UID, title: "Officer", company: "WFP", deadline: "2026-12-03", score: 75, dismissed: false }, { id: "j4", user_id: UID, title: "Lead", company: "IRC", dismissed: false });
  db.rows("applications").push({ id: "a2", user_id: UID, job_id: "j2", status: "Applied", applied_on: "2026-11-20", follow_ups_sent: 0 }, { id: "a3", user_id: UID, job_id: "j3", status: "Interested", follow_ups_sent: 0 }, { id: "a4", user_id: UID, job_id: "j4", status: "Interview Scheduled", interview_on: "2026-12-02", follow_ups_sent: 0 });
  const c = ctx(db, [], async () => ({ subject: "Following up on my application", body: "Dear team, ..." }));
  const r = await runFollowUps(c);
  assertEquals([r.drafted, r.reminded], [1, 1]);
  const o = db.rows("outbox");
  assertEquals(o.length, 1);
  assertEquals([o[0].status, o[0].created_by, o[0].kind, o[0].thread_id, o[0].subject], ["draft", "agent", "follow_up", "T-1", "Re: Following up on my application"]);
  const titles = db.rows("notifications").map((n) => n.title);
  assert(titles.some((t) => t.startsWith("Follow-up ready for approval")));
  assert(titles.some((t) => t.startsWith("Time to follow up: Analyst · UNDP")));
  assert(titles.some((t) => t.startsWith("Deadline 2026-12-03: Officer · WFP")));
  assert(titles.some((t) => t.startsWith("Interview tomorrow: Lead · IRC")));
  await runFollowUps(c);
  assertEquals(db.rows("outbox").length, 1, "no second draft while one is pending");
  assertEquals(db.rows("notifications").length, titles.length, "no duplicate reminders");
});

Deno.test("gmail: revoked access asks the user to reconnect instead of failing silently", async () => {
  const db = new FakeDb(); seedProfile(db);
  db.tokens.push({ user_id: UID, email: "amina@gmail.com", refresh_token: "R" });
  const g = await gmailAccess(ctx(db, [], undefined, async () => { throw Object.assign(new Error("Token has been expired or revoked."), { code: "invalid_grant" }); }));
  assertEquals(g, null);
  assertEquals(db.rows("notifications")[0].title, "Reconnect Gmail");
});
