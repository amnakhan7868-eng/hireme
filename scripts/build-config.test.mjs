// Tests for the build-time config writer: right values in, secrets refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./build-config.mjs", import.meta.url));
const run = (env) => {
  const out = join(mkdtempSync(join(tmpdir(), "hp-cfg-")), "config.js");
  const r = spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HP_CONFIG_OUT: out, ...env }, encoding: "utf8" });
  return { code: r.status, out: existsSync(out) ? readFileSync(out, "utf8") : null, msg: (r.stdout || "") + (r.stderr || "") };
};
const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.sig`;

test("writes config.js from the public URL and publishable key (trailing /rest/v1/ tolerated)", () => {
  const r = run({ VERCEL: "1", SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co/rest/v1/", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_abc" });
  assert.equal(r.code, 0, r.msg);
  assert.match(r.out, /SUPABASE_URL: "https:\/\/abcdefghijklmnopqrst\.supabase\.co"/);
  assert.match(r.out, /SUPABASE_ANON_KEY: "sb_publishable_abc"/);
});

test("accepts Vercel's Supabase-integration names and the legacy anon key", () => {
  const r = run({ VERCEL: "1", NEXT_PUBLIC_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt("anon") });
  assert.equal(r.code, 0, r.msg);
});

test("refuses the secret key so it can never be published", () => {
  for (const key of ["sb_secret_xyz", jwt("service_role")]) {
    const r = run({ VERCEL: "1", SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", SUPABASE_PUBLISHABLE_KEY: key });
    assert.equal(r.code, 1); assert.equal(r.out, null); assert.match(r.msg, /SECRET key/);
  }
});

test("fails clearly on a host when the variables are missing or wrong", () => {
  assert.match(run({ VERCEL: "1" }).msg, /set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY/);
  assert.match(run({ VERCEL: "1", SUPABASE_URL: "http://localhost:54321", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_x" }).msg, /should look like/);
});
