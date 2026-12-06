// The job agent: search + score, send approved emails, read the inbox, follow-ups, reminders, digest.
// Everything takes a Ctx so it can run for a signed-in user (agent function) or for every user (agent-cron), and be tested with fakes.
import {
  addDays, b64url, buildMime, classifySector, clip, extractApplyEmail, fingerprint, followUpDue, gmailText, guessCategory, headerOf,
  isJobRelated, isoTime, masterCvText, matchApplication, matchesPrefs, nextStatus, parseAddress, type AppRef, type Job, type Msg, type Prefs,
} from "./lib.ts";
import { FETCHERS } from "./sources.ts";

// deno-lint-ignore no-explicit-any
type Db = any;
export type Ctx = {
  db: Db; uid: string; fetch: typeof fetch; env: (k: string) => string; today: string;
  ai: (prompt: string, json?: boolean) => Promise<any>;
  refreshGoogle: (refreshToken: string) => Promise<{ access_token: string }>;
};
export class AgentError extends Error { constructor(public status: number, message: string) { super(message); } }

const must = <T>(r: { data: T; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data; };
const nowIso = () => new Date().toISOString();

export async function notify(c: Ctx, n: { kind: string; title: string; body?: string; ref_table?: string; ref_id?: string; dedupe_key?: string; due_at?: string }) {
  const { error } = await c.db.from("notifications").insert({ user_id: c.uid, ...n });
  if (error && error.code !== "23505") throw new Error(error.message); // 23505 = already notified
}
async function log(c: Ctx, step: string, status: "done" | "failed", payload: unknown) {
  await c.db.from("agent_runs").insert({ user_id: c.uid, step, status, payload });
}
export async function loadProfile(c: Ctx) {
  const p = must(await c.db.from("profiles").select("*").eq("id", c.uid).maybeSingle()) as Record<string, any> | null;
  if (!p) throw new AgentError(404, "Profile not found");
  return p;
}
export const candidateText = (p: Record<string, any>) => {
  const head = [["Target roles", p.target_titles], ["Experience", p.experience], ["Skills", p.skills], ["Locations", p.locations], ["Qualifications", p.certifications]]
    .filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
  return clip(`${head}\n${masterCvText(p.master_cv) || p.cv_text || ""}`, 9000);
};
const splitList = (s: unknown) => String(s ?? "").split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
export function prefsOf(p: Record<string, any>): Prefs {
  const sp = (p.search_prefs ?? {}) as Prefs;
  return {
    keywords: sp.keywords?.length ? sp.keywords : splitList(p.target_titles),
    exclude: sp.exclude ?? [], locations: sp.locations ?? [], remote_ok: sp.remote_ok ?? true, sectors: sp.sectors ?? [],
  };
}

// ======================= 2. Find jobs =======================
export async function runSearch(c: Ctx, opts: { scoreLimit?: number } = {}) {
  const p = await loadProfile(c), prefs = prefsOf(p);
  const sources = must(await c.db.from("job_sources").select("*").eq("user_id", c.uid).eq("enabled", true)) as Record<string, any>[];
  if (!sources.length) throw new AgentError(400, "No job sources are switched on. Choose sources in Find Jobs > Search settings.");
  const found: Job[] = [], report: Record<string, unknown>[] = [];
  for (const s of sources) {
    const f = FETCHERS[s.provider as keyof typeof FETCHERS];
    if (!f) { report.push({ provider: s.provider, error: "unknown source" }); continue; }
    try {
      const jobs = await f(s.config ?? {}, prefs, c);
      found.push(...jobs); report.push({ provider: s.provider, found: jobs.length });
      await c.db.from("job_sources").update({ last_run_at: nowIso() }).eq("id", s.id);
    } catch (e) { report.push({ provider: s.provider, error: clip((e as Error).message, 200) }); }
  }
  const seen = new Set<string>();
  const rows = found.filter((j) => j.title && matchesPrefs({ ...j, sector: j.sector ?? classifySector(j.company) }, prefs)).map((j) => {
    const description = clip(j.description, 20000), fp = fingerprint(j.title, j.company);
    return {
      user_id: c.uid, source: j.source, external_id: clip(j.external_id, 300), title: clip(j.title, 300), company: clip(j.company, 200), location: clip(j.location, 200),
      country: j.country ?? null, description, url: /^https?:\/\//.test(j.url) ? j.url : "", posted_at: j.posted_at ?? null, deadline: j.deadline ?? null,
      sector: j.sector ?? classifySector(j.company), apply_email: j.apply_email ?? extractApplyEmail(`${j.how_to_apply ?? ""}\n${description}`),
      how_to_apply: j.how_to_apply ? clip(j.how_to_apply, 4000) : null, salary_text: j.salary_text ?? null, fingerprint: fp,
    };
  }).filter((r) => !seen.has(r.fingerprint) && seen.add(r.fingerprint)).slice(0, 200);

  const inserted = rows.length
    ? must(await c.db.from("jobs").upsert(rows, { onConflict: "user_id,fingerprint", ignoreDuplicates: true }).select("id,title,company,location,description,deadline")) as Record<string, any>[]
    : [];
  if (inserted.length) must(await c.db.from("applications").insert(inserted.map((j) => ({ user_id: c.uid, job_id: j.id }))));
  await c.db.from("jobs").update({ expired: true }).eq("user_id", c.uid).eq("expired", false).lt("deadline", c.today);

  const scored = await scoreJobs(c, p, inserted.slice(0, opts.scoreLimit ?? 30));
  const good = scored.filter((s) => s.score >= (p.min_match ?? 60)).sort((a, b) => b.score - a.score);
  if (good.length) {
    await notify(c, {
      kind: "new_match", title: `${good.length} new job${good.length > 1 ? "s" : ""} match your profile`,
      body: good.slice(0, 5).map((g) => `${g.score}% · ${g.title} · ${g.company}`).join("\n"), ref_table: "jobs", ref_id: good[0].id,
    });
  }
  await c.db.from("profiles").update({ last_agent_run_at: nowIso() }).eq("id", c.uid);
  const result = { found: found.length, matched: rows.length, added: inserted.length, scored: scored.length, good: good.length, sources: report };
  await log(c, "search", "done", result);
  return result;
}

/** Scores jobs against the candidate in batches of 6 (one AI call per batch). Skips quietly without a CV. */
export async function scoreJobs(c: Ctx, p: Record<string, any>, jobs: Record<string, any>[]) {
  const cv = candidateText(p);
  if (!jobs.length || cv.replace(/\s/g, "").length < 80) return [];
  const out: { id: string; title: string; company: string; score: number }[] = [];
  for (let i = 0; i < jobs.length; i += 6) {
    const batch = jobs.slice(i, i + 6);
    try {
      const r = await c.ai(`Score how well this candidate fits EACH job, strictly from evidence in the candidate data (0 = no fit, 100 = perfect).
Return JSON {"results":[{"i":<job index>,"score":0-100,"why":"one sentence","missing":["up to 4 missing requirements"]}]}
CANDIDATE:
${cv}
JOBS:
${batch.map((j, k) => `[${k}] ${j.title} at ${j.company} (${j.location || "location n/a"})\n${clip(j.description, 1500)}`).join("\n\n")}`, true);
      for (const x of (r?.results ?? []) as Record<string, any>[]) {
        const j = batch[Number(x.i)];
        if (!j || typeof x.score !== "number") continue;
        const score = Math.max(0, Math.min(100, Math.round(x.score)));
        await c.db.from("jobs").update({ score, why: clip(String(x.why ?? ""), 400), missing: (Array.isArray(x.missing) ? x.missing : []).slice(0, 5).map((m: unknown) => clip(String(m), 80)) }).eq("id", j.id).eq("user_id", c.uid);
        out.push({ id: j.id, title: j.title, company: j.company, score });
      }
    } catch { /* AI down or bad JSON: jobs stay unscored, user can score manually */ }
  }
  return out;
}

// ======================= Gmail access =======================
export async function gmailAccess(c: Ctx): Promise<{ token: string; email: string; last_sync_at: string | null } | null> {
  const rows = must(await c.db.rpc("gmail_token_get", { p_user: c.uid })) as { email: string; refresh_token: string; last_sync_at: string | null }[] | null;
  const t = rows?.[0];
  if (!t) return null;
  try {
    const r = await c.refreshGoogle(t.refresh_token);
    return { token: r.access_token, email: t.email, last_sync_at: t.last_sync_at };
  } catch (e) {
    if ((e as { code?: string }).code === "invalid_grant") {
      await notify(c, { kind: "system", title: "Reconnect Gmail", body: "Google revoked or expired HirePilot's access. Open Settings and connect Gmail again.", dedupe_key: `gmail-revoked:${c.today}` });
      return null;
    }
    throw e;
  }
}
async function gmailApi(c: Ctx, token: string, path: string, init: RequestInit = {}) {
  const r = await c.fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Gmail error ${r.status}: ${clip(j?.error?.message ?? "", 200)}`);
  return j;
}

// ======================= 4. Send an approved email =======================
const MIME: Record<string, string> = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", txt: "text/plain", md: "text/markdown" };
export async function sendOutbox(c: Ctx, id: string) {
  if (typeof id !== "string" || !id) throw new AgentError(400, "Missing email id");
  const p = await loadProfile(c);
  const g = await gmailAccess(c);
  if (!g) throw new AgentError(409, "Connect Gmail in Settings first.");
  const { count } = await c.db.from("outbox").select("id", { count: "exact", head: true }).eq("user_id", c.uid).eq("status", "sent").gte("sent_at", c.today + "T00:00:00Z");
  if ((count ?? 0) >= (p.daily_send_cap ?? 15)) throw new AgentError(429, `Daily sending limit reached (${p.daily_send_cap}). You can change it in Settings.`);
  // Claim the row: only an APPROVED email moves to "sending", exactly once, even if the button is double-clicked.
  const row = must(await c.db.from("outbox").update({ status: "sending" }).eq("id", id).eq("user_id", c.uid).eq("status", "approved").select("*").maybeSingle()) as Record<string, any> | null;
  if (!row) throw new AgentError(409, "This email is not approved, or it was already sent.");
  try {
    const atts = [];
    let total = 0;
    for (const a of (row.attachments ?? []) as { path?: string; filename?: string }[]) {
      if (typeof a?.path !== "string" || !a.path.startsWith(c.uid + "/") || a.path.includes("..")) throw new Error("Attachment is not one of your files");
      const { data: blob, error } = await c.db.storage.from("cvs").download(a.path);
      if (error || !blob) throw new Error(`Could not read attachment ${a.filename ?? a.path}`);
      const data = new Uint8Array(await blob.arrayBuffer());
      total += data.length;
      if (total > 18_000_000) throw new Error("Attachments are too large (max 18 MB in total)");
      const filename = a.filename || a.path.split("/").pop()!;
      atts.push({ filename, mime: MIME[filename.split(".").pop()!.toLowerCase()] ?? "application/octet-stream", data });
    }
    const raw = buildMime({ from: g.email, to: row.to_email, cc: row.cc, subject: row.subject, text: row.body, inReplyTo: row.in_reply_to, attachments: atts });
    const sent = await gmailApi(c, g.token, "messages/send", { method: "POST", body: JSON.stringify({ raw: b64url(raw), ...(row.thread_id ? { threadId: row.thread_id } : {}) }) });
    must(await c.db.from("outbox").update({ status: "sent", sent_at: nowIso(), gmail_message_id: sent.id, thread_id: sent.threadId, error: null }).eq("id", id));
    await afterSend(c, p, row, sent.threadId);
    return { ok: true, gmail_id: sent.id };
  } catch (e) {
    await c.db.from("outbox").update({ status: "failed", error: clip((e as Error).message, 500) }).eq("id", id);
    throw e;
  }
}
async function afterSend(c: Ctx, p: Record<string, any>, row: Record<string, any>, threadId: string) {
  const days = p.follow_up_days ?? 7, fu = addDays(c.today, days);
  if (row.application_id) {
    const a = must(await c.db.from("applications").select("*").eq("id", row.application_id).maybeSingle()) as Record<string, any> | null;
    if (a) {
      const patch: Record<string, unknown> = { gmail_thread_id: threadId, follow_up_on: fu };
      if (row.kind === "application") {
        patch.channel = "email";
        if (["Interested", "To Apply"].includes(a.status)) patch.status = "Applied";
        if (!a.applied_on) patch.applied_on = c.today;
      }
      if (row.kind === "follow_up") patch.follow_ups_sent = (a.follow_ups_sent ?? 0) + 1;
      await c.db.from("applications").update(patch).eq("id", a.id);
    }
  }
  if (row.contact_id) await c.db.from("contacts").update({ status: "messaged", last_contacted_at: nowIso(), follow_up_on: addDays(c.today, 7) }).eq("id", row.contact_id);
  if (row.inbox_id) await c.db.from("inbox_messages").update({ handled: true }).eq("id", row.inbox_id);
}

// ======================= 6. Read the inbox =======================
const KIND_FOR: Record<string, string> = { interview: "interview", assessment: "assessment", offer: "offer", rejection: "rejection", application_update: "application_update" };
const TITLE_FOR: Record<string, string> = { interview: "Interview invitation", assessment: "Assessment / test", offer: "Offer", rejection: "Application outcome", application_update: "Application update", reply: "Reply", linkedin: "LinkedIn", other: "Email" };
export async function syncInbox(c: Ctx) {
  const g = await gmailAccess(c);
  if (!g) return { skipped: "Gmail not connected" };
  const since = g.last_sync_at ? `after:${Math.floor(Date.parse(g.last_sync_at) / 1000) - 3600}` : "newer_than:14d";
  const list = await gmailApi(c, g.token, `messages?maxResults=60&q=${encodeURIComponent(`${since} -in:sent -in:chats -category:promotions -category:social`)}`);
  const ids: string[] = (list.messages ?? []).map((m: { id: string }) => m.id);
  const have = ids.length ? new Set((must(await c.db.from("inbox_messages").select("gmail_id").eq("user_id", c.uid).in("gmail_id", ids)) as { gmail_id: string }[]).map((x) => x.gmail_id)) : new Set();
  const todo = ids.filter((i) => !have.has(i)).slice(0, 40);

  const apps = must(await c.db.from("applications").select("id,job_id,status,notes,gmail_thread_id,interview_on").eq("user_id", c.uid)) as Record<string, any>[];
  const jobs = must(await c.db.from("jobs").select("id,title,company,apply_email,url").eq("user_id", c.uid)) as Record<string, any>[];
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const refs: AppRef[] = apps.map((a) => { const j = jobOf.get(a.job_id) ?? {}; return { id: a.id, company: j.company ?? null, apply_email: j.apply_email ?? null, url: j.url ?? null, gmail_thread_id: a.gmail_thread_id }; });
  const contacts = must(await c.db.from("contacts").select("id,name,email,status").eq("user_id", c.uid)) as Record<string, any>[];

  const picked: (Msg & { app: string | null; received_at: string | null; message_id: string })[] = [];
  for (const id of todo) {
    const m = await gmailApi(c, g.token, `messages/${id}?format=full`);
    const from = parseAddress(headerOf(m.payload ?? {}, "From"));
    if (from.email === (g.email ?? "").toLowerCase()) continue;
    const msg: Msg = { gmail_id: id, thread_id: m.threadId, from_email: from.email, from_name: from.name, subject: headerOf(m.payload ?? {}, "Subject"), body: clip(gmailText(m.payload ?? {}), 4000) };
    const app = matchApplication(msg, refs);
    const fromContact = contacts.some((k) => k.email && k.email.toLowerCase() === from.email);
    if (!app && !fromContact && !isJobRelated(msg)) continue; // personal mail is never stored
    picked.push({ ...msg, app, received_at: isoTime(Number(m.internalDate)), message_id: headerOf(m.payload ?? {}, "Message-ID") });
  }

  // Classify in batches of 8; fall back to keyword rules if AI is unavailable.
  const cls: Record<string, { category: string; summary: string; event_at: string | null; job_related: boolean }> = {};
  for (let i = 0; i < picked.length; i += 8) {
    const batch = picked.slice(i, i + 8);
    let res: Record<string, any>[] = [];
    try {
      res = (await c.ai(`Classify each email a job seeker received. Return JSON {"results":[{"i":<index>,"job_related":true|false,"category":"interview|assessment|offer|rejection|application_update|reply|linkedin|other","summary":"one sentence: who wrote, what they want, any date/time and what the candidate must do","event_at":"ISO 8601 date-time of a scheduled interview/test if stated, else null"}]}
Today is ${c.today}.
${batch.map((m, k) => `[${k}] FROM: ${m.from_name} <${m.from_email}>\nSUBJECT: ${m.subject}\n${clip(m.body, 1500)}`).join("\n\n")}`, true))?.results ?? [];
    } catch { /* fallback below */ }
    batch.forEach((m, k) => {
      const r = res.find((x) => Number(x.i) === k);
      const category = r && TITLE_FOR[r.category] ? r.category : guessCategory(m);
      cls[m.gmail_id] = { category, summary: clip(String(r?.summary ?? m.subject), 400), event_at: isoTime(r?.event_at), job_related: r ? r.job_related !== false : true };
    });
  }

  let stored = 0, updated = 0;
  for (const m of picked) {
    const k = cls[m.gmail_id];
    if (!k.job_related && !m.app) continue;
    const ins = must(await c.db.from("inbox_messages").upsert({
      user_id: c.uid, gmail_id: m.gmail_id, thread_id: m.thread_id, message_id: m.message_id || null, from_email: m.from_email, from_name: m.from_name,
      subject: clip(m.subject, 300), snippet: clip(m.body, 500), received_at: m.received_at, category: k.category, summary: k.summary, event_at: k.event_at, application_id: m.app,
    }, { onConflict: "user_id,gmail_id", ignoreDuplicates: true }).select("id").maybeSingle()) as { id: string } | null;
    if (!ins) continue;
    stored++;
    let what = "";
    if (m.app) {
      const a = apps.find((x) => x.id === m.app)!, j = jobOf.get(a.job_id) ?? {};
      const ns = nextStatus(a.status, k.category);
      const patch: Record<string, unknown> = { last_activity_at: m.received_at ?? nowIso(), notes: clip(`${a.notes ? a.notes + "\n" : ""}[${(m.received_at ?? nowIso()).slice(0, 10)}] ${k.category}: ${k.summary}`, 4000) };
      if (ns) { patch.status = ns; a.status = ns; updated++; }
      if (k.category === "interview" && k.event_at) patch.interview_on = k.event_at.slice(0, 10);
      await c.db.from("applications").update(patch).eq("id", a.id);
      what = `${j.title ?? ""} · ${j.company ?? ""}`;
    }
    const ct = contacts.find((x) => x.email && x.email.toLowerCase() === m.from_email) ??
      (k.category === "linkedin" && /sent you a message|replied/i.test(m.subject) ? contacts.find((x) => x.name && m.subject.toLowerCase().includes(String(x.name).toLowerCase())) : undefined);
    if (ct && ct.status !== "replied") await c.db.from("contacts").update({ status: "replied" }).eq("id", ct.id);
    await notify(c, {
      kind: KIND_FOR[k.category] ?? "reply", title: `${TITLE_FOR[k.category] ?? "Email"}${what ? ": " + what : ct ? ": " + ct.name : ""}`,
      body: `${m.from_name || m.from_email}: ${k.summary}`, ref_table: "inbox_messages", ref_id: ins.id, dedupe_key: `mail:${m.gmail_id}`, due_at: k.event_at ?? undefined,
    });
  }
  await c.db.rpc("gmail_token_touch", { p_user: c.uid });
  const result = { checked: ids.length, new: todo.length, stored, status_updates: updated };
  await log(c, "inbox", "done", result);
  return result;
}

// ======================= 7. Follow-ups, deadlines, interview reminders =======================
export async function runFollowUps(c: Ctx) {
  const p = await loadProfile(c), days = p.follow_up_days ?? 7;
  const apps = must(await c.db.from("applications").select("*").eq("user_id", c.uid).in("status", ["Interested", "To Apply", "Applied", "Interview Scheduled"])) as Record<string, any>[];
  const jobs = must(await c.db.from("jobs").select("id,title,company,apply_email,deadline,dismissed,score").eq("user_id", c.uid)) as Record<string, any>[];
  const jobOf = new Map(jobs.map((j) => [j.id, j]));
  const open = must(await c.db.from("outbox").select("application_id").eq("user_id", c.uid).eq("kind", "follow_up").in("status", ["draft", "approved", "sending"])) as { application_id: string }[];
  const hasDraft = new Set(open.map((o) => o.application_id));
  const cv = candidateText(p);
  let drafted = 0, reminded = 0;

  for (const a of apps.filter((x) => followUpDue(x as any, c.today, days)).slice(0, 10)) {
    const j = jobOf.get(a.job_id);
    if (!j) continue;
    const key = `fu:${a.id}:${a.follow_ups_sent ?? 0}`;
    const to = j.apply_email;
    if (to && !hasDraft.has(a.id)) {
      let d: { subject?: string; body?: string } = {};
      try {
        d = await c.ai(`Write a short, polite follow-up email (under 120 words) from the candidate about their application for "${j.title}" at ${j.company}, sent on ${a.applied_on}. Restate interest and one relevant strength from the candidate data. No invented facts. Sign with the candidate's name if known.
Return JSON {"subject":"...","body":"..."}
CANDIDATE:
${clip(cv, 3000)}`, true);
      } catch { /* fallback text below */ }
      const subject = clip(d.subject || `Following up: ${j.title} application`, 200);
      const body = d.body || `Dear Hiring Team,\n\nI applied for the ${j.title} position on ${a.applied_on} and wanted to confirm my continued interest. I would welcome the chance to discuss how I can contribute.\n\nKind regards,\n${p.full_name ?? ""}`;
      const { error } = await c.db.from("outbox").insert({ user_id: c.uid, kind: "follow_up", created_by: "agent", status: "draft", application_id: a.id, to_email: to, subject: subject.startsWith("Re:") || !a.gmail_thread_id ? subject : `Re: ${subject}`, body, thread_id: a.gmail_thread_id ?? null });
      if (!error) { drafted++; await notify(c, { kind: "follow_up", title: `Follow-up ready for approval: ${j.title} · ${j.company}`, body: "Review it in Outbox, then approve and send.", ref_table: "applications", ref_id: a.id, dedupe_key: key }); }
    } else if (!to) {
      reminded++;
      await notify(c, { kind: "follow_up", title: `Time to follow up: ${j.title} · ${j.company}`, body: `You applied on ${a.applied_on} through the employer's site and have no reply yet. Check the portal, or message the recruiter from Networking.`, ref_table: "applications", ref_id: a.id, dedupe_key: key });
    }
  }

  const soon = addDays(c.today, 3), tomorrow = addDays(c.today, 1);
  for (const a of apps) {
    const j = jobOf.get(a.job_id);
    if (!j || j.dismissed) continue;
    if (["Interested", "To Apply"].includes(a.status) && j.deadline && j.deadline >= c.today && j.deadline <= soon && (j.score == null || j.score >= (p.min_match ?? 60)))
      await notify(c, { kind: "deadline", title: `Deadline ${j.deadline}: ${j.title} · ${j.company}`, body: "Prepare and submit this application soon.", ref_table: "jobs", ref_id: j.id, dedupe_key: `dl:${j.id}`, due_at: j.deadline });
    if (a.interview_on === tomorrow)
      await notify(c, { kind: "interview", title: `Interview tomorrow: ${j.title} · ${j.company}`, body: "Open Interview Coach for your prep plan and a mock interview.", ref_table: "applications", ref_id: a.id, dedupe_key: `iv:${a.id}:${a.interview_on}`, due_at: a.interview_on });
  }
  const contacts = must(await c.db.from("contacts").select("id,name,company,follow_up_on").eq("user_id", c.uid).eq("status", "messaged").lte("follow_up_on", c.today)) as Record<string, any>[];
  for (const k of contacts)
    await notify(c, { kind: "outreach", title: `No reply yet from ${k.name}${k.company ? " (" + k.company + ")" : ""}`, body: "Consider one polite follow-up message, or mark them as no reply.", ref_table: "contacts", ref_id: k.id, dedupe_key: `cfu:${k.id}:${k.follow_up_on}` });

  const result = { drafted, reminded, contacts_due: contacts.length };
  await log(c, "followups", "done", result);
  return result;
}

// ======================= Daily digest to the user's own inbox =======================
export async function sendDigest(c: Ctx, weekday = new Date().getUTCDay()) {
  const p = await loadProfile(c);
  if (p.alert_frequency === "off" || !p.notify_email || (p.alert_frequency === "weekly" && weekday !== 1)) return { skipped: "alerts off" };
  const since = new Date(Date.now() - (p.alert_frequency === "weekly" ? 7 : 1) * 864e5).toISOString();
  const ns = must(await c.db.from("notifications").select("kind,title,body,created_at").eq("user_id", c.uid).eq("read", false).gte("created_at", since).order("created_at", { ascending: false }).limit(40)) as Record<string, any>[];
  const { count: drafts } = await c.db.from("outbox").select("id", { count: "exact", head: true }).eq("user_id", c.uid).eq("status", "draft");
  if (!ns.length && !drafts) return { skipped: "nothing new" };
  const g = await gmailAccess(c);
  if (!g) return { skipped: "Gmail not connected" };
  const text = `HirePilot ${p.alert_frequency} summary\n\n${ns.map((n) => `• ${n.title}${n.body ? "\n  " + String(n.body).replace(/\n/g, "\n  ") : ""}`).join("\n\n")}${drafts ? `\n\n${drafts} email draft(s) are waiting for your approval in the Outbox.` : ""}\n\nOpen HirePilot: ${c.env("APP_URL") || "(your HirePilot address)"}\n`;
  const raw = buildMime({ from: g.email, to: g.email, subject: `HirePilot: ${ns.length} update${ns.length === 1 ? "" : "s"}${drafts ? `, ${drafts} draft(s) to approve` : ""}`, text });
  await gmailApi(c, g.token, "messages/send", { method: "POST", body: JSON.stringify({ raw: b64url(raw) }) });
  await c.db.from("notifications").update({ emailed_at: nowIso() }).eq("user_id", c.uid).is("emailed_at", null).gte("created_at", since);
  return { sent: ns.length };
}
