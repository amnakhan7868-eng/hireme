// Tests for the configuration checker (node:test, no dependencies). Run: npm run test:scripts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, LOCAL_ONLY, mask, parseEnv } from "./env.mjs";

const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role, ref: "abcdefghijklmnopqrst" })).toString("base64url")}.sig`;
const GOOD = {
  OPENAI_API_KEY: "sk-proj-" + "a".repeat(40), OPENAI_MODEL: "gpt-4o-mini", APP_URL: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "GOCSPX-" + "b".repeat(28), CRON_SECRET: "c0ffee".repeat(11),
  JSEARCH_API_KEY: "", RELIEFWEB_APPNAME: "",
};
function setup(env, cfgKey = jwt("anon"), gitignore = ".env\nweb/config.js\n") {
  const d = mkdtempSync(join(tmpdir(), "hp-env-"));
  const p = { env: join(d, ".env"), config: join(d, "config.js"), gitignore: join(d, ".gitignore") };
  writeFileSync(p.env, Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n"));
  writeFileSync(p.gitignore, gitignore);
  if (cfgKey !== null) writeFileSync(p.config, `window.HP_CONFIG = { SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", SUPABASE_ANON_KEY: "${cfgKey}" };`);
  return p;
}

test("a complete, correct setup passes and never prints a full secret", () => {
  const r = check(setup(GOOD));
  assert.deepEqual(r.errors, []);
  const shown = r.lines.join("\n");
  for (const v of Object.values(GOOD).filter((v) => v.length > 8)) assert.ok(!shown.includes(v), "secret printed in clear");
  assert.equal(mask("sk-proj-abcdefghijkl"), "sk-p…kl (20 chars)");
});

test("the secret service key in the browser config is caught", () => {
  assert.ok(check(setup(GOOD, jwt("service_role"))).errors.some((e) => e.includes("SECRET service key")));
  assert.ok(check(setup(GOOD, "sb_secret_abc")).errors.some((e) => e.includes("SECRET service key")));
  assert.deepEqual(check(setup(GOOD, "sb_publishable_abc")).errors, []);
});

test("placeholders, bad formats, quotes and SUPABASE_* names are reported", () => {
  const r = check(setup({ ...GOOD, OPENAI_API_KEY: "sk-...", APP_URL: "http://myapp.com/", CRON_SECRET: "short", SUPABASE_URL: "x" }));
  assert.ok(r.errors.some((e) => e.startsWith("OPENAI_API_KEY still holds")));
  assert.ok(r.errors.some((e) => e.startsWith("APP_URL looks wrong")));
  assert.ok(r.errors.some((e) => e.startsWith("CRON_SECRET looks wrong")));
  assert.ok(r.errors.some((e) => e.startsWith("SUPABASE_URL looks wrong")));
  assert.deepEqual(parseEnv('A="x"\nB = y').problems, ['A: remove the quotes around the value', 'line 2: expected NAME=value with no spaces around "="']);
});

test("missing required values are errors, missing optional ones are warnings", () => {
  const r = check(setup({ ...GOOD, APP_URL: "" }));
  assert.ok(r.errors.some((e) => e.startsWith("APP_URL is empty")));
  assert.ok(r.warnings.some((w) => w.startsWith("JSEARCH_API_KEY is empty (optional)")));
});

test(".env must be git-ignored", () => {
  assert.ok(check(setup(GOOD, jwt("anon"), "node_modules\n")).errors.some((e) => e.includes(".gitignore must list .env")));
});

test("Supabase reference values are validated, matched to web/config.js, and never uploaded", () => {
  const sb = { SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x", SUPABASE_SECRET_KEY: "sb_secret_y" };
  assert.deepEqual(check(setup({ ...GOOD, ...sb }, "sb_publishable_x")).errors, []);
  assert.ok(check(setup({ ...GOOD, ...sb, SUPABASE_SECRET_KEY: "sb_publishable_x" }, "sb_publishable_x")).errors.some((e) => e.startsWith("SUPABASE_SECRET_KEY looks wrong")));
  assert.ok(check(setup({ ...GOOD, ...sb, SUPABASE_URL: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co" }, "sb_publishable_x")).errors.some((e) => e.includes("differs from SUPABASE_URL")));
  assert.ok(check(setup({ ...GOOD, ...sb, SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co/rest/v1/" }, "sb_publishable_x")).errors.some((e) => e.startsWith("SUPABASE_URL looks wrong")));
  assert.ok(["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"].every(LOCAL_ONLY) && !LOCAL_ONLY("OPENAI_API_KEY"));
});

test("any one AI provider is enough; none is an error; keys in the wrong slot are caught", () => {
  const noAi = { ...GOOD, OPENAI_API_KEY: "" };
  assert.ok(check(setup(noAi)).errors.some((e) => e.startsWith("Add at least one AI key")));
  for (const [k, v] of [["GEMINI_API_KEY", "AIza" + "x".repeat(35)], ["GEMINI_API_KEY", "AQ.Ab8" + "x".repeat(40)], ["GROQ_API_KEY", "gsk_" + "y".repeat(52)], ["OPENROUTER_API_KEY", "sk-or-v1-" + "z".repeat(64)]])
    assert.deepEqual(check(setup({ ...noAi, [k]: v })).errors, [], k);
  assert.ok(check(setup({ ...noAi, OPENAI_API_KEY: "sk-or-v1-" + "z".repeat(64) })).errors.some((e) => e.startsWith("OPENAI_API_KEY looks wrong")));
});

test("Gmail is optional, but needs both Google values or neither", () => {
  assert.deepEqual(check(setup({ ...GOOD, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" })).errors, []);
  assert.ok(check(setup({ ...GOOD, GOOGLE_CLIENT_SECRET: "" })).errors.some((e) => e.startsWith("Gmail needs both")));
});
