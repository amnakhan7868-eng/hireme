// Reads and validates .env and web/config.js. Never prints a secret: values are shown masked.
// Usage: npm run env:check            (format checks only, nothing leaves your computer)
//        npm run env:check -- --live  (also asks OpenAI / RapidAPI whether each key works)
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const paths = { env: root + ".env", config: root + "web/config.js", gitignore: root + ".gitignore" };

export function parseEnv(text) {
  const out = {}, problems = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith("#")) return;
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) { problems.push(`line ${i + 1}: expected NAME=value with no spaces around "="`); return; }
    const v = m[2];
    if (/^\s|\s$/.test(v)) problems.push(`${m[1]}: remove spaces at the start/end of the value`);
    if (/^["'].*["']$/.test(v)) problems.push(`${m[1]}: remove the quotes around the value`);
    out[m[1]] = v.trim().replace(/^["'](.*)["']$/, "$1");
  });
  return { values: out, problems };
}
export const mask = (v) => (!v ? "(empty)" : v.length <= 8 ? "••••" : `${v.slice(0, 4)}…${v.slice(-2)} (${v.length} chars)`);

const RULES = [
  // AI: at least one of these four keys is required (checked below); more keys = automatic fallback.
  ["OPENAI_API_KEY", false, (v) => /^sk-(?!or-)[A-Za-z0-9_-]{20,}$/.test(v), "starts with sk- (platform.openai.com/api-keys); an sk-or-... key belongs in OPENROUTER_API_KEY"],
  ["GEMINI_API_KEY", false, (v) => /^(AIza[A-Za-z0-9_-]{30,}|AQ.[A-Za-z0-9._-]{20,})$/.test(v), "starts with AIza or AQ. (aistudio.google.com/app/apikey)"],
  ["GROQ_API_KEY", false, (v) => /^gsk_[A-Za-z0-9]{20,}$/.test(v), "starts with gsk_ (console.groq.com/keys)"],
  ["OPENROUTER_API_KEY", false, (v) => /^sk-or-[A-Za-z0-9_-]{20,}$/.test(v), "starts with sk-or- (openrouter.ai/settings/keys)"],
  ["OPENAI_MODEL", false, (v) => /^[a-z0-9.:/_-]+$/i.test(v), "e.g. gpt-4o-mini"],
  ["GEMINI_MODEL", false, (v) => /^[a-z0-9.:/_-]+$/i.test(v), "e.g. gemini-flash-latest"],
  ["GROQ_MODEL", false, (v) => /^[a-z0-9.:/_-]+$/i.test(v), "e.g. openai/gpt-oss-120b"],
  ["OPENROUTER_MODEL", false, (v) => /^[a-z0-9.:/_-]+$/i.test(v), "e.g. openrouter/free"],
  ["AI_PROVIDER_ORDER", false, (v) => v.split(",").every((x) => ["openai", "gemini", "groq", "openrouter"].includes(x.trim())), "comma list of openai, gemini, groq, openrouter"],
  ["APP_URL", true, (v) => { try { const u = new URL(v); return (u.protocol === "https:" || u.hostname === "localhost") && !v.endsWith("/"); } catch { return false; } }, "a full address like http://localhost:3000 or https://your-site, no / at the end (https unless localhost)"],
  // Gmail is optional: without it, emails are sent from your own mail app and replies are tracked by hand.
  ["GOOGLE_CLIENT_ID", false, (v) => /\.apps\.googleusercontent\.com$/.test(v), "ends with .apps.googleusercontent.com"],
  ["GOOGLE_CLIENT_SECRET", false, (v) => v.length >= 20, "the client secret from Google (usually starts with GOCSPX-)"],
  ["CRON_SECRET", true, (v) => v.length >= 32 && !/^(.)\1+$/.test(v), "at least 32 random characters (see README)"],
  ["JSEARCH_API_KEY", false, (v) => /^[A-Za-z0-9]{30,}$/.test(v), "the X-RapidAPI-Key value"],
  ["RELIEFWEB_APPNAME", false, (v) => /^[A-Za-z0-9._-]{3,80}$/.test(v), "the appname ReliefWeb approved"],
  // Local reference only: npm run deploy never uploads SUPABASE_* lines (Supabase injects its own into functions).
  ["SUPABASE_URL", false, (v) => /^https:\/\/[a-z]{20}\.supabase\.co$/.test(v), "https://<project-ref>.supabase.co (no /rest/v1/ at the end)"],
  ["SUPABASE_PUBLISHABLE_KEY", false, (v) => v.startsWith("sb_publishable_") || jwtRole(v) === "anon", "the sb_publishable_... (or legacy anon) key"],
  ["SUPABASE_SECRET_KEY", false, (v) => v.startsWith("sb_secret_") || jwtRole(v) === "service_role", "the sb_secret_... (or legacy service_role) key"],
];
const QUIET = new Set(["OPENAI_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "OPENAI_MODEL", "GEMINI_MODEL", "GROQ_MODEL", "OPENROUTER_MODEL", "AI_PROVIDER_ORDER", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"]);
export const AI_KEYS = ["OPENAI_API_KEY", "GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"];
/** Lines in .env that stay on this computer: never uploaded as function secrets. */
export const LOCAL_ONLY = (k) => k.startsWith("SUPABASE_");

function jwtRole(key) {
  try { return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role ?? null; } catch { return null; }
}
export function readConfigJs(p = paths) {
  if (!existsSync(p.config)) return null;
  const t = readFileSync(p.config, "utf8");
  return { url: t.match(/SUPABASE_URL:\s*"([^"]*)"/)?.[1] ?? "", key: t.match(/SUPABASE_ANON_KEY:\s*"([^"]*)"/)?.[1] ?? "" };
}

/** Returns { errors, warnings, lines, values } without printing secrets. */
export function check(p = paths) {
  const errors = [], warnings = [], lines = [];
  if (!existsSync(p.env)) return { errors: [".env is missing: copy .env.example to .env and fill it in"], warnings, lines, values: {} };
  const { values, problems } = parseEnv(readFileSync(p.env, "utf8"));
  errors.push(...problems);
  for (const [k, required, ok, hint] of RULES) {
    const v = values[k] ?? "";
    // Empty optional tuning values (models, order) are normal: no warning for them.
    if (!v) { if (required) errors.push(`${k} is empty: ${hint}`); else if (!QUIET.has(k)) warnings.push(`${k} is empty (optional): ${hint}`); lines.push(`  ${required ? "✗" : "-"} ${k} ${mask(v)}`); continue; }
    if (v.includes("...") || /YOUR|PASTE/i.test(v)) { errors.push(`${k} still holds the example placeholder`); lines.push(`  ✗ ${k} placeholder`); continue; }
    if (!ok(v)) { errors.push(`${k} looks wrong: ${hint}`); lines.push(`  ✗ ${k} ${mask(v)}`); continue; }
    lines.push(`  ✓ ${k} ${mask(v)}`);
  }
  for (const k of Object.keys(values)) {
    if (!RULES.some((r) => r[0] === k) && k !== "OAUTH_STATE_SECRET") warnings.push(`${k} is not used by HirePilot`);
  }
  if (!AI_KEYS.some((k) => values[k])) errors.push(`Add at least one AI key: ${AI_KEYS.join(", ")} (free: Gemini, Groq, OpenRouter)`);
  if (!!values.GOOGLE_CLIENT_ID !== !!values.GOOGLE_CLIENT_SECRET) errors.push("Gmail needs both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (or leave both empty to skip Gmail)");
  if (values.SUPABASE_PUBLISHABLE_KEY && values.SUPABASE_PUBLISHABLE_KEY === values.SUPABASE_SECRET_KEY) errors.push("SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY are the same value");
  const gi = existsSync(p.gitignore) ? readFileSync(p.gitignore, "utf8") : "";
  if (!/^\.env$/m.test(gi)) errors.push(".gitignore must list .env so secrets are never committed");

  const cfg = readConfigJs(p);
  if (!cfg) warnings.push("web/config.js is missing (npm run deploy creates it, or copy web/config.example.js)");
  else {
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(cfg.url) && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(cfg.url)) errors.push("web/config.js: SUPABASE_URL should look like https://abcd1234.supabase.co");
    const role = jwtRole(cfg.key);
    if (role === "service_role" || cfg.key.startsWith("sb_secret_")) errors.push("web/config.js holds the SECRET service key. Replace it with the anon/publishable key NOW and rotate the secret key in Supabase.");
    else if (role !== "anon" && !cfg.key.startsWith("sb_publishable_")) errors.push("web/config.js: SUPABASE_ANON_KEY is not an anon/publishable key");
    if (values.SUPABASE_URL && cfg.url && values.SUPABASE_URL !== cfg.url) errors.push("web/config.js: SUPABASE_URL differs from SUPABASE_URL in .env (two different projects?)");
    if (values.SUPABASE_PUBLISHABLE_KEY && cfg.key && values.SUPABASE_PUBLISHABLE_KEY !== cfg.key) warnings.push("web/config.js uses a different public key than SUPABASE_PUBLISHABLE_KEY in .env");
    lines.push(`  ${errors.some((e) => e.startsWith("web/config.js")) ? "✗" : "✓"} web/config.js ${cfg.url || "(no url)"}`);
  }
  return { errors, warnings, lines, values };
}

/** Optional live checks: each key is sent only to the service that issued it. */
export async function live(values) {
  const out = [];
  const probe = async (name, url, headers) => {
    try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) }); out.push(`${r.ok ? "  ✓" : "  ✗"} ${name}: ${r.ok ? "accepted" : "rejected (" + r.status + ")"}`); return r.ok; }
    catch (e) { out.push(`  ? ${name}: could not reach the service (${e.message})`); return null; }
  };
  // A tiny real request per AI provider: proves the key AND the model the app will use (same defaults as llm.ts).
  for (const [name, key, base, model] of [
    ["OpenAI", values.OPENAI_API_KEY, "https://api.openai.com/v1", values.OPENAI_MODEL || "gpt-4o-mini"],
    ["Gemini", values.GEMINI_API_KEY, "https://generativelanguage.googleapis.com/v1beta/openai", values.GEMINI_MODEL || "gemini-flash-latest"],
    ["Groq", values.GROQ_API_KEY, "https://api.groq.com/openai/v1", values.GROQ_MODEL || "openai/gpt-oss-120b"],
    ["OpenRouter", values.OPENROUTER_API_KEY, "https://openrouter.ai/api/v1", values.OPENROUTER_MODEL || "openrouter/free"],
  ]) {
    if (!key) continue;
    try {
      const r = await fetch(`${base}/chat/completions`, {
        method: "POST", signal: AbortSignal.timeout(45000), headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with the single word OK." }] }),
      });
      const body = await r.text();
      const reason = r.ok ? "" : (() => { try { const j = JSON.parse(body); return String((Array.isArray(j) ? j[0] : j)?.error?.message ?? "").slice(0, 140); } catch { return ""; } })();
      out.push(r.ok ? `  ✓ ${name} (${model}): answered` : `  ✗ ${name} (${model}): rejected (${r.status})${reason ? " " + reason : ""}`);
    } catch (e) { out.push(`  ? ${name}: could not reach the service (${e.message})`); }
  }
  if (values.JSEARCH_API_KEY) await probe("JSearch key", "https://jsearch.p.rapidapi.com/search-v2?query=accountant&country=pk&num_pages=1&fields=job_title", { "X-RapidAPI-Key": values.JSEARCH_API_KEY, "X-RapidAPI-Host": "jsearch.p.rapidapi.com" });
  if (values.GOOGLE_CLIENT_ID) out.push("  - Google client: checked when you press Connect Gmail in the app (it cannot be tested without signing in)");
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = check();
  console.log("HirePilot configuration\n" + r.lines.join("\n"));
  if (process.argv.includes("--live") && !r.errors.some((e) => e.startsWith(".env is missing"))) console.log("\nLive checks\n" + (await live(r.values)).join("\n"));
  if (r.warnings.length) console.log("\nWarnings\n" + r.warnings.map((w) => "  - " + w).join("\n"));
  if (r.errors.length) { console.log("\nFix these\n" + r.errors.map((e) => "  - " + e).join("\n")); process.exitCode = 1; }
  else console.log("\nAll required settings look right.");
}
