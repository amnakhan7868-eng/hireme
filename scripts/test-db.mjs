// Runs every migration plus the RLS/constraint tests on an in-memory PostgreSQL (PGlite: no install needed).
// Usage: npm run test:db    (scripts/test-db.sh does the same against a local PostgreSQL server with psql)
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const list = (dir) => readdirSync(new URL(dir, root)).filter((f) => f.endsWith(".sql")).sort();
// Test files keep the Supabase stand-ins ("stubs") and the tests in one file, split by psql's \if.
const split = (sql) => {
  const m = sql.match(/\\if :\{\?stubs\}([\s\S]*?)\\else([\s\S]*?)\\endif/);
  if (!m) throw new Error("test file is missing the \\if :{?stubs} ... \\else ... \\endif layout");
  return { stubs: m[1], tests: m[2] };
};

const db = new PGlite();
const lines = [];
const exec = async (label, sql) => {
  try { await db.exec(sql, { onNotice: (n) => lines.push(n.message) }); }
  catch (e) { lines.push(`FAIL ${label}: ${e.message}`); }
};

await exec("stubs", split(read("supabase/tests/rls_test.sql")).stubs);
for (const f of list("supabase/migrations/")) await exec(`migration ${f}`, read(`supabase/migrations/${f}`));
for (const f of list("supabase/tests/")) await exec(f, split(read(`supabase/tests/${f}`)).tests);

const shown = lines.filter((l) => /^(PASS|FAIL)/.test(l));
shown.forEach((l) => console.log(l));
const fails = shown.filter((l) => l.startsWith("FAIL")).length;
console.log(`\nDB: ${shown.length - fails} passed, ${fails} failed`);
process.exitCode = fails ? 1 : 0;
