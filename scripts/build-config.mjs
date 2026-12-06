// Writes web/config.js from environment variables at build time (Vercel, Netlify, any static host),
// because config.js is git-ignored and so never reaches the host from GitHub.
// Needs only PUBLIC values. Refuses a secret/service key so it can never be published by mistake.
//   SUPABASE_URL              (or NEXT_PUBLIC_SUPABASE_URL)        e.g. https://abcd...xyz.supabase.co
//   SUPABASE_PUBLISHABLE_KEY  (or SUPABASE_ANON_KEY / NEXT_PUBLIC_SUPABASE_ANON_KEY)
// Locally, with no variables set, an existing web/config.js is kept as it is.
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const out = process.env.HP_CONFIG_OUT || fileURLToPath(new URL("../web/config.js", import.meta.url));
const pick = (...names) => names.map((n) => (process.env[n] || "").trim()).find(Boolean) || "";
const url = pick("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL").replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
const key = pick("SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY");
const fail = (m) => { console.error(`✗ build-config: ${m}`); process.exit(1); };

if (!url && !key) {
  if (process.env.VERCEL || process.env.CI || process.env.NETLIFY) fail("set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in your host's environment variables.");
  if (existsSync(out)) { console.log("build-config: no variables set, keeping the existing web/config.js"); process.exit(0); }
  fail("no web/config.js and no SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY variables.");
}
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) fail(`SUPABASE_URL should look like https://<project-ref>.supabase.co (got "${url.slice(0, 60)}")`);
const role = (() => { try { return JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role; } catch { return null; } })();
if (key.startsWith("sb_secret_") || role === "service_role") fail("that is the SECRET key. Use the publishable (anon) key: the secret key must never be put on a website.");
if (!key.startsWith("sb_publishable_") && role !== "anon") fail("SUPABASE_PUBLISHABLE_KEY should start with sb_publishable_ (or be the legacy anon key).");

writeFileSync(out, `// Generated at build time by scripts/build-config.mjs. Public values only; Row Level Security protects the data.\nwindow.HP_CONFIG = { SUPABASE_URL: ${JSON.stringify(url)}, SUPABASE_ANON_KEY: ${JSON.stringify(key)} };\n`);
console.log(`✓ build-config: wrote web/config.js for ${url}`);
