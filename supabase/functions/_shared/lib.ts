// Pure helpers shared by the Edge Functions. No network, no database: everything here is unit-tested (lib_test.ts).

export type Job = {
  source: string; external_id: string; title: string; company: string; location: string; country?: string | null;
  description: string; url: string; posted_at?: string | null; deadline?: string | null; sector?: string | null;
  apply_email?: string | null; how_to_apply?: string | null; salary_text?: string | null;
};
export type Prefs = { keywords?: string[]; exclude?: string[]; locations?: string[]; remote_ok?: boolean; sectors?: string[] };

// ---------- text ----------
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", bull: "•" };
export const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });

export function stripHtml(html: string): string {
  if (!html) return "";
  let s = html.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  if (!/[<&]/.test(s)) return s.trim();
  // Feeds often double-escape HTML (&lt;p&gt;): decode once first if there are no real tags.
  if (!/<[a-z!/]/i.test(s) && /&lt;[a-z/]/i.test(s)) s = decodeEntities(s);
  s = s.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<li[^>]*>/gi, "\n- ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|ul|ol|h[1-6]|tr|table|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  s = decodeEntities(s).replace(/[ \t ]+/g, " ").split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n");
  return s.trim();
}
export const clip = (s: string | null | undefined, n: number) => { const t = (s ?? "").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Same rule as the web app's norm(title+company), so manual and automatic copies of one vacancy collide. */
export const fingerprint = (title: string, company?: string | null) => norm(title + (company ?? "")) || ("x" + title.trim().toLowerCase()).slice(0, 200);

export function isoDate(v: unknown): string | null {
  if (v == null || v === "") return null;
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
export function isoTime(v: unknown): string | null {
  if (v == null || v === "") return null;
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
export const addDays = (isoDay: string, n: number) => new Date(Date.parse(isoDay + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// ---------- emails in job ads ----------
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
export const isEmail = (s: string) => /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(s);
export function extractApplyEmail(text: string | null | undefined): string | null {
  const found = [...new Set((text ?? "").match(EMAIL_RE) ?? [])].map((e) => e.replace(/\.+$/, "").toLowerCase())
    .filter((e) => !/^(no-?reply|donotreply|privacy|abuse|webmaster|info@reliefweb|.*@example\.)/.test(e) && !/\.(png|jpe?g|gif)$/.test(e));
  return found.find((e) => /(hr|career|job|recruit|vacanc|apply|application|talent|hiring|cv)/.test(e.split("@")[0])) ?? found[0] ?? null;
}

// ---------- sector ----------
const UN = /\b(united nations|undp|unicef|unhcr|wfp|world food programme|who\b|world health organi[sz]ation|iom\b|international organi[sz]ation for migration|unfpa|un women|fao\b|ilo\b|unops|unesco|unido|ocha|unodc|un-habitat|ifad|unaids|unep|itc\b|unv\b|un volunteers|unrwa|unicri|unitar|wipo|itu\b|icao|uncdf|unu\b|un\b)/i;
const IFI = /\b(world bank|ifc\b|international finance corporation|asian development bank|adb\b|imf\b|international monetary fund|aiib|islamic development bank|isdb|miga|ebrd|afdb|african development bank|european investment bank)\b/i;
const NGO = /\b(save the children|oxfam|international rescue committee|irc\b|mercy corps|action against hunger|acf\b|norwegian refugee council|nrc\b|care international|plan international|world vision|icrc|red cross|red crescent|msf\b|m[ée]decins sans fronti[eè]res|aga khan|akdn|islamic relief|concern worldwide|helpage|handicap international|humanity & inclusion|danish refugee council|drc\b|acted|solidarit[ée]s|welthungerhilfe|trócaire|catholic relief services|crs\b|relief international|internews|pathfinder|jhpiego|fhi ?360|population council|marie stopes|msi\b|ngo\b|foundation|trust\b|charity|non-?governmental)/i;
const GOV = /\b(government|ministry|ministries|federal|provincial|public service commission|fpsc|ppsc|spsc|kppsc|bpsc|authority|commission|directorate|department of|govt|state bank of pakistan|nadra|wapda|punjab|sindh|khyber|balochistan|islamabad capital territory)\b/i;
/** sourceType: ReliefWeb organisation types like "Non-governmental Organization", "International Organization", "Government". */
export function classifySector(company: string, sourceType?: string | null): Job["sector"] {
  const c = company ?? "", t = (sourceType ?? "").toLowerCase();
  if (IFI.test(c)) return "IFI";
  if (UN.test(c) || /un agency|united nations/.test(t)) return "UN";
  if (/non-governmental|\bngo\b|red cross|red crescent/.test(t)) return "NGO";
  if (/government/.test(t) || (GOV.test(c) && !NGO.test(c))) return "Government";
  if (NGO.test(c)) return "NGO";
  if (/international organization/.test(t)) return "UN";
  if (/academic|research/.test(t)) return "Other";
  return c ? "Corporate" : "Other";
}

// ---------- preference filter ----------
const lc = (s: unknown) => String(s ?? "").toLowerCase();
export function matchesPrefs(job: Job, p: Prefs): boolean {
  const title = lc(job.title), desc = lc(job.description).slice(0, 4000), loc = `${lc(job.location)} ${lc(job.country)}`;
  const kws = (p.keywords ?? []).map(lc).map((k) => k.trim()).filter(Boolean);
  if (kws.length && !kws.some((k) => title.includes(k) || desc.includes(k))) return false;
  const ex = (p.exclude ?? []).map(lc).map((k) => k.trim()).filter(Boolean);
  if (ex.some((k) => title.includes(k))) return false;
  if (p.sectors?.length && job.sector && !p.sectors.includes(job.sector)) return false;
  const locs = (p.locations ?? []).map(lc).map((k) => k.trim()).filter(Boolean);
  if (locs.length) {
    const remote = /remote|home[- ]based|anywhere|worldwide|telecommut/.test(loc + " " + title);
    if (!(locs.some((l) => loc.includes(l)) || (p.remote_ok && remote))) return false;
  }
  return true;
}

// ---------- RSS / Atom ----------
const tag = (xml: string, names: string[]) => {
  for (const n of names) {
    const m = xml.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, "i"));
    if (m) return m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1").trim();
  }
  return "";
};
export type FeedItem = { title: string; link: string; description: string; date: string | null; id: string; author: string; company: string; city: string; country: string };
export function parseFeed(xml: string): { title: string; items: FeedItem[] } {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) ?? [];
  const head = xml.split(/<item[\s>]|<entry[\s>]/i)[0];
  const items = blocks.map((b) => {
    let link = tag(b, ["link"]);
    if (!link) { const m = b.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>(?![\s\S]*rel=["']self)/i); link = m ? m[1] : ""; }
    link = decodeEntities(link);
    const title = stripHtml(decodeEntities(tag(b, ["title"])));
    return { title, link, description: stripHtml(tag(b, ["content:encoded", "description", "summary", "content"])), date: isoTime(tag(b, ["pubDate", "published", "updated", "dc:date"])), id: tag(b, ["guid", "id"]) || link || title, author: stripHtml(tag(b, ["dc:creator", "author", "source"])),
      // Non-standard tags some job boards add (Mustakbil uses <company>, <city>, <country>).
      company: stripHtml(tag(b, ["company", "job:company", "hiringOrganization"])), city: stripHtml(tag(b, ["city", "job:city"])), country: stripHtml(tag(b, ["country", "job:country"])) };
  }).filter((i) => i.title);
  return { title: stripHtml(tag(head, ["title"])), items };
}

// ---------- Gmail message building (RFC 5322 / MIME) ----------
const enc = new TextEncoder();
export function b64(bytes: Uint8Array | string): string {
  const u = typeof bytes === "string" ? enc.encode(bytes) : bytes;
  let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export const b64url = (x: Uint8Array | string) => b64(x).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function fromB64url(s: string): string {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
/** Removes CR/LF so user or AI text can never inject extra email headers. */
export const oneLine = (s: string) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();
export const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const wrap76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n");
export type Attachment = { filename: string; mime: string; data: Uint8Array };
export function buildMime(m: { from?: string; to: string; cc?: string | null; subject: string; text: string; inReplyTo?: string | null; references?: string | null; attachments?: Attachment[] }): string {
  for (const a of [m.to, ...(m.cc ? [m.cc] : [])]) if (!isEmail(oneLine(a))) throw new Error("Invalid recipient address");
  const h = [
    ...(m.from ? [`From: ${oneLine(m.from)}`] : []), `To: ${oneLine(m.to)}`, ...(m.cc ? [`Cc: ${oneLine(m.cc)}`] : []),
    `Subject: ${encodeHeader(oneLine(m.subject))}`, "MIME-Version: 1.0",
    ...(m.inReplyTo ? [`In-Reply-To: ${oneLine(m.inReplyTo)}`, `References: ${oneLine(m.references || m.inReplyTo)}`] : []),
  ];
  const body = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap76(b64(m.text.replace(/\r?\n/g, "\r\n")))].join("\r\n");
  if (!m.attachments?.length) return [...h, body].join("\r\n");
  const bnd = "hp_" + crypto.randomUUID().replace(/-/g, "");
  const parts = m.attachments.map((a) => [
    `--${bnd}`, `Content-Type: ${oneLine(a.mime)}; name="${encodeHeader(oneLine(a.filename).replace(/"/g, ""))}"`,
    `Content-Disposition: attachment; filename="${encodeHeader(oneLine(a.filename).replace(/"/g, ""))}"`, "Content-Transfer-Encoding: base64", "", wrap76(b64(a.data)),
  ].join("\r\n"));
  return [...h, `Content-Type: multipart/mixed; boundary="${bnd}"`, "", `--${bnd}`, body, ...parts, `--${bnd}--`, ""].join("\r\n");
}

// ---------- Gmail message reading ----------
type GPart = { mimeType?: string; body?: { data?: string }; parts?: GPart[]; headers?: { name: string; value: string }[] };
export const headerOf = (p: GPart, name: string) => p.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
export function parseAddress(v: string): { name: string; email: string } {
  const m = v.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
  return m ? { name: m[1].trim(), email: m[2].trim().toLowerCase() } : { name: "", email: v.trim().toLowerCase() };
}
export function gmailText(p: GPart): string {
  const plain: string[] = [], html: string[] = [];
  const walk = (x: GPart) => {
    if (x.mimeType === "text/plain" && x.body?.data) plain.push(fromB64url(x.body.data));
    else if (x.mimeType === "text/html" && x.body?.data) html.push(stripHtml(fromB64url(x.body.data)));
    x.parts?.forEach(walk);
  };
  walk(p);
  return (plain.join("\n") || html.join("\n")).replace(/\r/g, "");
}

// ---------- inbox triage ----------
const JOB_WORDS = /\b(application|applied|apply|candidate|candidacy|interview|shortlist|short-list|assessment|written test|test invitation|assignment|vacanc|position|recruit|hiring|offer|talent acquisition|human resources|thank you for your interest|regret|unfortunately|selection process|next steps?|your cv|your resume|job reference|requisition)/i;
const NOISE = /(job alert|jobs? (for|matching) you|recommended jobs|new jobs|jobs you may|is hiring|people you may know|newsletter|webinar|digest|weekly roundup|promoted|sale|discount|unsubscribe from this alert)/i;
export type Msg = { gmail_id: string; thread_id: string; from_email: string; from_name: string; subject: string; body: string };
export function isJobRelated(m: Msg): boolean {
  const head = `${m.subject} ${m.from_name}`;
  if (/linkedin\.com$/.test(m.from_email.split("@")[1] ?? "")) return /(sent you a message|new message|accepted your invitation|your application|application was (viewed|sent)|replied)/i.test(m.subject);
  if (NOISE.test(head)) return false;
  return JOB_WORDS.test(head) || JOB_WORDS.test(m.body.slice(0, 1500));
}
export function guessCategory(m: Msg): string {
  const t = `${m.subject}\n${m.body.slice(0, 2500)}`.toLowerCase();
  if (/linkedin\.com$/.test(m.from_email.split("@")[1] ?? "")) return "linkedin";
  if (/(pleased to offer|offer letter|offer of employment|we are delighted to offer)/.test(t)) return "offer";
  if (/(regret|unfortunately|not been (selected|shortlisted)|other candidates|not (be )?moving forward|unsuccessful)/.test(t)) return "rejection";
  if (/(interview|meet with the panel|schedule a call|calendly)/.test(t)) return "interview";
  if (/(assessment|written test|online test|assignment|technical test|exercise)/.test(t)) return "assessment";
  if (/(received your application|thank you for applying|application (has been )?received|under review)/.test(t)) return "application_update";
  return "reply";
}
const GENERIC = /(^|\.)(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|proton|aol|linkedin|greenhouse|lever|myworkdayjobs|workday|smartrecruiters|icims|taleo|successfactors|oraclecloud|bamboohr|recruitee|workable|jobvite|ashbyhq|reliefweb|indeed|rozee|mustakbil|google|microsoft|zoho|mailchimp|sendgrid|amazonses)\.[a-z.]+$/;
export const domainOf = (s: string | null | undefined) => {
  if (!s) return "";
  const d = (s.includes("@") ? s.split("@")[1] : (() => { try { return new URL(s).hostname; } catch { return ""; } })()).toLowerCase();
  return d.replace(/^(www|careers|jobs|career|recruitment|hr|apply|mail|email|e)\./, "");
};
export type AppRef = { id: string; company: string | null; apply_email: string | null; url: string | null; gmail_thread_id: string | null };
/** Finds which tracked application an incoming email is about: same Gmail thread, then sender domain, then company name. */
export function matchApplication(m: Msg, apps: AppRef[]): string | null {
  const byThread = apps.find((a) => a.gmail_thread_id && a.gmail_thread_id === m.thread_id);
  if (byThread) return byThread.id;
  const d = domainOf(m.from_email);
  if (d && !GENERIC.test(d)) {
    const hit = apps.find((a) => [domainOf(a.apply_email), domainOf(a.url)].some((x) => x && !GENERIC.test(x) && (x === d || d.endsWith("." + x) || x.endsWith("." + d))));
    if (hit) return hit.id;
  }
  const hay = norm(`${m.from_name} ${m.subject} ${m.body.slice(0, 600)}`);
  const named = apps.filter((a) => a.company && norm(a.company).length >= 3 && hay.includes(norm(a.company)))
    .sort((a, b) => norm(b.company!).length - norm(a.company!).length);
  return named[0]?.id ?? null;
}
export const STATUS_FOR: Record<string, string> = { interview: "Interview Scheduled", assessment: "Assessment", offer: "Offer Received", rejection: "Rejected" };
const ORDER = ["Interested", "To Apply", "Applied", "Assessment", "Interview Scheduled", "Interview Completed", "Offer Received"];
/** Moves an application forward only (a late "thanks for applying" email must not undo an interview). Rejection always applies. */
export function nextStatus(current: string, category: string): string | null {
  const s = STATUS_FOR[category];
  if (!s || s === current) return null;
  if (s === "Rejected") return current === "Offer Received" ? null : s;
  if (current === "Rejected") return null;
  return ORDER.indexOf(s) > ORDER.indexOf(current) ? s : null;
}

// ---------- follow-ups ----------
export type AppForFollowUp = { status: string; applied_on: string | null; last_activity_at: string | null; follow_ups_sent: number; follow_up_on: string | null };
export function followUpDue(a: AppForFollowUp, today: string, days: number, max = 2): boolean {
  if (a.status !== "Applied" || !a.applied_on || a.follow_ups_sent >= max) return false;
  const due = a.follow_up_on || addDays(a.applied_on, days * (a.follow_ups_sent + 1));
  if (due > today) return false;
  // A reply after applying means the conversation is alive: no chaser.
  return !(a.last_activity_at && a.last_activity_at.slice(0, 10) > a.applied_on);
}

// ---------- signed OAuth state ----------
const key = (secret: string) => crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
export async function signState(payload: Record<string, unknown>, secret: string): Promise<string> {
  const body = b64url(JSON.stringify({ ...payload, t: Date.now() }));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}
export async function verifyState(token: string, secret: string, maxAgeMs = 15 * 60_000): Promise<Record<string, unknown> | null> {
  const [body, sig] = (token ?? "").split(".");
  if (!body || !sig) return null;
  const raw = Uint8Array.from(atob(sig.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(sig.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  if (!(await crypto.subtle.verify("HMAC", await key(secret), raw, enc.encode(body)))) return null;
  const p = JSON.parse(fromB64url(body));
  return typeof p.t === "number" && Date.now() - p.t < maxAgeMs ? p : null;
}
export function safeEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// ---------- master CV ----------
export type MasterCv = Record<string, unknown>;
const arr = (v: unknown): Record<string, string>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
/** Renders the structured master CV as plain text for AI prompts. Empty sections are skipped. */
export function masterCvText(cv: MasterCv | null | undefined): string {
  if (!cv || typeof cv !== "object") return "";
  const c = (cv.contact ?? {}) as Record<string, string>, out: string[] = [];
  const line = (...xs: (string | undefined)[]) => xs.filter((x) => x && String(x).trim()).join(" | ");
  if (c.name) out.push(c.name, line(c.email, c.phone, c.location, c.linkedin, c.website));
  if (cv.summary) out.push("", "SUMMARY", String(cv.summary));
  const sec = (title: string, key: string, f: (x: Record<string, string>) => string) => { const xs = arr(cv[key]); if (xs.length) out.push("", title, ...xs.map(f)); };
  sec("EXPERIENCE", "experience", (x) => `${line(x.title, x.org, x.location, [x.start, x.end].filter(Boolean).join(" - "))}\n${(x.bullets ?? "").split("\n").filter((b) => b.trim()).map((b) => "- " + b.replace(/^[-•*]\s*/, "")).join("\n")}`);
  sec("EDUCATION", "education", (x) => line(x.degree, x.institution, x.location, [x.start, x.end].filter(Boolean).join(" - ")) + (x.details ? "\n  " + x.details : ""));
  if (cv.skills) out.push("", "SKILLS", String(cv.skills));
  sec("CERTIFICATIONS", "certifications", (x) => "- " + line(x.name, x.issuer, x.year));
  sec("TRAININGS", "trainings", (x) => "- " + line(x.name, x.provider, x.year));
  sec("PROJECTS", "projects", (x) => `- ${line(x.name, x.role, x.dates)}${x.details ? ": " + x.details : ""}`);
  sec("AWARDS", "awards", (x) => `- ${line(x.name, x.year)}${x.details ? ": " + x.details : ""}`);
  sec("PUBLICATIONS", "publications", (x) => "- " + line(x.title, x.venue, x.year));
  sec("VOLUNTEERING", "volunteering", (x) => `- ${line(x.role, x.org, x.dates)}${x.details ? ": " + x.details : ""}`);
  sec("LANGUAGES", "languages", (x) => "- " + line(x.language, x.level));
  sec("MEMBERSHIPS", "memberships", (x) => "- " + line(x.name, x.details));
  return out.join("\n").trim();
}
