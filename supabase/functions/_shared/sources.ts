// Job-source fetchers. Each returns normalised Job objects; filtering, de-duplication and scoring happen in agent.ts.
// Endpoints verified live on 2026-12-01 (see README "Job sources"). Undocumented ones (UN Careers, UNDP, Workday) can change
// without notice: a failing source is reported in the run log and the others still run.
import { classifySector, clip, decodeEntities, extractApplyEmail, isoDate, isoTime, parseFeed, stripHtml, type Job, type Prefs } from "./lib.ts";

type Cfg = Record<string, any>;
type Env = { fetch: typeof fetch; env: (k: string) => string };
type Fetcher = (cfg: Cfg, prefs: Prefs, c: Env) => Promise<Job[]>;

const UA = "HirePilot/1.0 (personal job-search assistant)";
const MAX_BYTES = 6_000_000;

/** Refuses anything but public https hosts, so user-entered feed URLs cannot reach internal services. */
export function safeUrl(u: string): URL {
  let url: URL;
  try { url = new URL(u); } catch { throw new Error(`Invalid URL: ${clip(u, 80)}`); }
  const h = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443") throw new Error("Only plain https:// URLs are allowed");
  if (!h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) throw new Error("That host is not allowed");
  return url;
}
async function get(c: Env, url: string, init: RequestInit = {}, kind: "json" | "text" = "json"): Promise<any> {
  const r = await c.fetch(safeUrl(url).toString(), { ...init, redirect: "follow", signal: AbortSignal.timeout(25_000), headers: { "User-Agent": UA, Accept: kind === "json" ? "application/json" : "application/rss+xml, application/atom+xml, application/xml, text/xml", ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  const text = await r.text();
  if (text.length > MAX_BYTES) throw new Error("Response too large");
  return kind === "json" ? JSON.parse(text) : text;
}
/** A 200 answer that is not a feed (bot check, login page, error page) must be reported, not counted as "0 jobs". */
export function asFeed(xml: string, host: string) {
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(xml.slice(0, 3000))) throw new Error(`${host} did not return a feed (it may be blocking automated requests)`);
  return parseFeed(xml);
}
/** "Data Analyst Jobs in Lahore, Pakistan" -> "Data Analyst" (job boards pad feed titles for search engines). */
export const cleanTitle = (s: string) => s.replace(/\s+jobs?\s+in\s+[^|]+$/i, "").trim() || s;
const list = (v: unknown): string[] => (Array.isArray(v) ? v : String(v ?? "").split(/[,\n]/)).map((x) => String(x).trim()).filter(Boolean);
const queriesFrom = (cfg: Cfg, prefs: Prefs) => (list(cfg.queries).length ? list(cfg.queries) : (prefs.keywords ?? []).slice(0, 5));
const slug = (s: string) => { if (!/^[A-Za-z0-9_.-]{1,80}$/.test(s)) throw new Error(`Invalid board name: ${clip(s, 40)}`); return s; };

// ---------- ReliefWeb (UN agencies, INGOs, NGOs, governments) ----------
const RW_FIELDS = ["title", "url", "source.name", "source.type.name", "country.name", "city.name", "date.created", "date.closing", "body", "how_to_apply", "career_categories.name"];
const reliefweb: Fetcher = async (cfg, _p, c) => {
  const iso3 = String(cfg.country_iso3 ?? "PAK").toUpperCase(), countryId = Number(cfg.country_id ?? 182);
  const appname = c.env("RELIEFWEB_APPNAME");
  if (appname) {
    const filter = { operator: "AND", conditions: [{ field: "country.iso3", value: iso3 }, { field: "status", value: "open" }] };
    const r = await get(c, `https://api.reliefweb.int/v2/jobs?appname=${encodeURIComponent(appname)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "latest", limit: 100, filter, fields: { include: RW_FIELDS }, ...(cfg.query ? { query: { value: String(cfg.query) } } : {}) }),
    });
    return (r.data ?? []).map((d: any): Job => {
      const f = d.fields ?? {}, src = f.source?.[0] ?? {}, company = src.name ?? "";
      return {
        source: "reliefweb", external_id: String(d.id), title: f.title ?? "", company, location: [f.city?.[0]?.name, f.country?.[0]?.name].filter(Boolean).join(", "),
        country: f.country?.[0]?.name ?? null, description: stripHtml(f.body ?? ""), how_to_apply: stripHtml(f.how_to_apply ?? ""), url: f.url ?? `https://reliefweb.int/job/${d.id}`,
        posted_at: isoTime(f.date?.created), deadline: isoDate(f.date?.closing), sector: classifySector(company, src.type?.[0]?.name ?? src.type?.name),
        apply_email: extractApplyEmail(stripHtml(f.how_to_apply ?? "")),
      };
    });
  }
  // No approved appname yet: the public RSS feed has the same Pakistan listings (without organisation type).
  const xml = await get(c, `https://reliefweb.int/jobs/rss.xml?advanced-search=%28C${countryId}%29`, {}, "text");
  return asFeed(xml, "reliefweb.int").items.map((i): Job => {
    const grab = (label: string) => i.description.match(new RegExp(`${label}:\\s*([^\\n]+)`, "i"))?.[1]?.trim() ?? "";
    const company = grab("Organization") || grab("Source"), country = grab("Country") || "Pakistan";
    return {
      source: "reliefweb", external_id: i.link || i.id, title: i.title, company, location: country, country, url: i.link,
      description: i.description, posted_at: i.date, deadline: isoDate(grab("Closing date")), sector: classifySector(company), apply_email: extractApplyEmail(i.description),
    };
  });
};

// ---------- UN Careers / Inspira (UN Secretariat) ----------
const unCareers: Fetcher = async (cfg, prefs, c) => {
  const out: Job[] = [];
  for (const keyword of (queriesFrom(cfg, prefs).length ? queriesFrom(cfg, prefs) : [""]).slice(0, 4)) {
    const r = await get(c, "https://careers.un.org/api/public/opening/jo/list/filteredV2/en", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filterConfig: { keyword }, pagination: { page: 0, itemPerPage: 50, sortBy: "startDate", sortDirection: -1 } }),
    });
    for (const j of r?.data?.list ?? []) {
      const ds = (j.dutyStation ?? []).map((d: any) => d.description).filter(Boolean).join("; ");
      out.push({
        source: "un_careers", external_id: String(j.jobId), title: [j.postingTitle || j.jobTitle, j.jobLevel].filter(Boolean).join(", "), company: `United Nations${j.dept?.name ? " – " + j.dept.name : ""}`,
        location: ds, country: null, description: stripHtml(decodeEntities(j.jobDescription ?? "")), url: `https://careers.un.org/jobSearchDescription/${j.jobId}?language=en`,
        posted_at: isoTime(j.startDate), deadline: isoDate(j.endDate), sector: "UN",
      });
    }
  }
  return out;
};

// ---------- UNDP (Oracle Recruiting Cloud) ----------
const undp: Fetcher = async (cfg, prefs, c) => {
  const out: Job[] = [];
  for (const kw of [String(cfg.keyword ?? ""), ...queriesFrom(cfg, prefs)].filter((x, i, a) => a.indexOf(x) === i).slice(0, 4)) {
    const finder = `findReqs;siteNumber=CX_1,limit=50,sortBy=POSTING_DATES_DESC${kw ? `,keyword="${kw.replace(/["\\,;]/g, " ")}"` : ""}`;
    const r = await get(c, `https://estm.fa.em2.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList&finder=${encodeURIComponent(finder)}`);
    for (const j of r?.items?.[0]?.requisitionList ?? []) {
      out.push({
        source: "undp", external_id: String(j.Id), title: j.Title ?? "", company: "UNDP", location: j.PrimaryLocation ?? "", country: j.PrimaryLocationCountry ?? null,
        description: stripHtml([j.ShortDescriptionStr, j.ExternalDescriptionStr].filter(Boolean).join("\n")) || (j.Title ?? ""),
        url: `https://estm.fa.em2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/requisitions/job/${j.Id}`, posted_at: isoTime(j.PostedDate), deadline: isoDate(j.ExternalPostedEndDate), sector: "UN",
      });
    }
  }
  return out;
};

// ---------- Workday career sites (UNHCR and many MNCs) ----------
const workday: Fetcher = async (cfg, prefs, c) => {
  const out: Job[] = [];
  for (const s of (Array.isArray(cfg.sites) ? cfg.sites : []).slice(0, 8)) {
    const host = String(s.host ?? "").toLowerCase();
    if (!/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(host)) throw new Error(`Not a Workday host: ${clip(host, 60)}`);
    const tenant = slug(String(s.tenant)), site = slug(String(s.site)), name = String(s.name || tenant);
    const r = await get(c, `https://${host}/wday/cxs/${tenant}/${site}/jobs`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: String(s.search ?? queriesFrom(cfg, prefs)[0] ?? "") }),
    });
    for (const p of (r.jobPostings ?? []).slice(0, 20)) {
      let description = (p.bulletFields ?? []).join("\n"), deadline: string | null = null;
      try {
        const d = await get(c, `https://${host}/wday/cxs/${tenant}/${site}${p.externalPath}`);
        description = stripHtml(d?.jobPostingInfo?.jobDescription ?? "") || description;
        deadline = isoDate(d?.jobPostingInfo?.endDate);
      } catch { /* keep the summary */ }
      out.push({ source: "workday", external_id: `${tenant}:${p.externalPath}`, title: p.title ?? "", company: name, location: p.locationsText ?? "", description, url: `https://${host}/${site}${p.externalPath}`, posted_at: null, deadline, sector: classifySector(name) });
    }
  }
  return out;
};

// ---------- Company boards: Greenhouse, Lever, Ashby (MNCs and startups) ----------
const boards = (cfg: Cfg) => list(cfg.boards).slice(0, 25).map(slug);
const greenhouse: Fetcher = async (cfg, _p, c) => (await Promise.all(boards(cfg).map(async (b) => {
  const r = await get(c, `https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`);
  return (r.jobs ?? []).map((j: any): Job => ({
    source: "greenhouse", external_id: `${b}:${j.id}`, title: j.title ?? "", company: j.company_name || b, location: j.location?.name ?? "", description: stripHtml(decodeEntities(j.content ?? "")),
    url: j.absolute_url ?? "", posted_at: isoTime(j.first_published ?? j.updated_at), deadline: isoDate(j.application_deadline), sector: "Corporate",
  }));
}))).flat();
const lever: Fetcher = async (cfg, _p, c) => (await Promise.all(boards(cfg).map(async (b) => {
  const r = await get(c, `https://api.lever.co/v0/postings/${b}?mode=json`);
  return (Array.isArray(r) ? r : []).map((j: any): Job => ({
    source: "lever", external_id: `${b}:${j.id}`, title: j.text ?? "", company: b, location: j.categories?.location ?? j.categories?.allLocations?.join(", ") ?? "", country: j.country ?? null,
    description: [j.descriptionPlain, ...(j.lists ?? []).map((l: any) => `${l.text}\n${stripHtml(l.content ?? "")}`), j.additionalPlain].filter(Boolean).join("\n\n"),
    url: j.hostedUrl ?? "", posted_at: isoTime(j.createdAt), sector: "Corporate",
  }));
}))).flat();
const ashby: Fetcher = async (cfg, _p, c) => (await Promise.all(boards(cfg).map(async (b) => {
  const r = await get(c, `https://api.ashbyhq.com/posting-api/job-board/${b}`);
  return (r.jobs ?? []).filter((j: any) => j.isListed !== false).map((j: any): Job => ({
    source: "ashby", external_id: `${b}:${j.id}`, title: j.title ?? "", company: b, location: [j.location, j.isRemote ? "Remote" : ""].filter(Boolean).join(" · "),
    country: j.address?.postalAddress?.addressCountry ?? null, description: j.descriptionPlain ?? stripHtml(j.descriptionHtml ?? ""), url: j.jobUrl ?? "", posted_at: isoTime(j.publishedAt), sector: "Startup",
  }));
}))).flat();

// ---------- JSearch (Google for Jobs: LinkedIn, Indeed, Glassdoor, Rozee and company sites) ----------
const jsearch: Fetcher = async (cfg, prefs, c) => {
  const key = c.env("JSEARCH_API_KEY");
  if (!key) throw new Error("JSEARCH_API_KEY is not set on the server");
  const out: Job[] = [];
  // Free plan = 200 requests/month: at most 3 queries per run.
  for (const q of queriesFrom(cfg, prefs).slice(0, 3)) {
    const p = new URLSearchParams({ query: q, num_pages: "1", country: String(cfg.country ?? "pk").toLowerCase(), date_posted: String(cfg.date_posted ?? "week") });
    // API v5 (verified live 2026-12-09): the endpoint is /search-v2 (old /search answers 404) and jobs sit in data.jobs.
    const r = await get(c, `https://jsearch.p.rapidapi.com/search-v2?${p}`, { headers: { "X-RapidAPI-Key": key, "X-RapidAPI-Host": "jsearch.p.rapidapi.com" } });
    const list: any[] = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.jobs) ? r.data.jobs : [];
    for (const j of list) out.push({
      source: "jsearch", external_id: String(j.job_id), title: j.job_title ?? "", company: j.employer_name ?? "", location: j.job_location || [j.job_city, j.job_country].filter(Boolean).join(", "),
      country: j.job_country ?? null, description: j.job_description ?? "", url: j.job_apply_link ?? j.job_google_link ?? "", posted_at: isoTime(j.job_posted_at_datetime_utc),
      salary_text: j.job_min_salary ? `${j.job_min_salary}-${j.job_max_salary ?? ""} ${j.job_salary_period ?? ""}`.trim() : null, sector: classifySector(j.employer_name ?? ""),
    });
  }
  return out;
};

// ---------- RSS / Atom (Mustakbil, WHO, ReliefWeb searches, any board with a feed) ----------
const rss: Fetcher = async (cfg, _p, c) => (await Promise.all((Array.isArray(cfg.feeds) ? cfg.feeds : []).slice(0, 12).map(async (f: any) => {
  const xml = await get(c, String(f.url), {}, "text");
  const feed = asFeed(xml, safeUrl(String(f.url)).hostname);
  return feed.items.slice(0, 200).map((i): Job => {
    const company = i.company || String(f.name || feed.title || "");
    return {
      source: "rss", external_id: i.id, title: cleanTitle(i.title), company, location: [i.city, i.country].filter(Boolean).join(", "), country: i.country || null, description: i.description,
      url: i.link, posted_at: i.date, deadline: null, sector: f.sector || classifySector(company), apply_email: extractApplyEmail(i.description),
    };
  });
}))).flat();

// ---------- Remote boards ----------
const remotive: Fetcher = async (cfg, prefs, c) => {
  const r = await get(c, `https://remotive.com/api/remote-jobs?limit=100${queriesFrom(cfg, prefs)[0] ? `&search=${encodeURIComponent(queriesFrom(cfg, prefs)[0])}` : ""}`);
  return (r.jobs ?? []).map((j: any): Job => ({
    source: "remotive", external_id: String(j.id), title: j.title ?? "", company: j.company_name ?? "", location: `Remote (${j.candidate_required_location || "anywhere"})`,
    description: stripHtml(j.description ?? ""), url: j.url ?? "", posted_at: isoTime(j.publication_date), salary_text: j.salary || null, sector: "Startup",
  }));
};
const arbeitnow: Fetcher = async (_cfg, _p, c) => {
  const r = await get(c, "https://www.arbeitnow.com/api/job-board-api?page=1");
  return (r.data ?? []).map((j: any): Job => ({
    source: "arbeitnow", external_id: j.slug, title: j.title ?? "", company: j.company_name ?? "", location: j.remote ? `Remote · ${j.location ?? ""}` : j.location ?? "",
    description: stripHtml(j.description ?? ""), url: j.url ?? "", posted_at: isoTime(j.created_at), sector: "Corporate",
  }));
};

export const FETCHERS = { reliefweb, un_careers: unCareers, undp, workday, greenhouse, lever, ashby, jsearch, rss, remotive, arbeitnow };
export type Provider = keyof typeof FETCHERS;
