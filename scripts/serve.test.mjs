// Tests for the local server: serves the app with security headers, refuses traversal and hidden files.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { server } from "./serve.mjs";

let port;
before(() => new Promise((ok) => server.listen(0, "127.0.0.1", () => { port = server.address().port; ok(); })));
after(() => new Promise((ok) => server.close(ok)));
// Raw request so paths like /../ are sent exactly as written (fetch would normalise them).
const get = (path, method = "GET") => new Promise((ok, no) => {
  const r = request({ host: "127.0.0.1", port, path, method }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: b })); });
  r.on("error", no); r.end();
});

test("serves the app with security headers", async () => {
  const r = await get("/");
  assert.equal(r.status, 200);
  assert.match(r.body, /<title>HirePilot · Your job search, piloted<\/title>/);
  assert.match(r.body, /property="og:image" content="https:\/\/[^"]+\/og\.jpg"/); // link previews need an absolute image URL
  const og = await get("/og.jpg"); assert.equal(og.status, 200); assert.match(og.headers["content-type"], /image\/jpeg/);
  const fav = await get("/favicon.svg"), png = await get("/icon-180.png");
  assert.equal(fav.status, 200); assert.match(fav.headers["content-type"], /image\/svg\+xml/);
  assert.equal(png.status, 200); assert.match(png.headers["content-type"], /image\/png/);
  assert.equal(r.headers["x-frame-options"], "DENY");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.match(r.headers["content-type"], /text\/html/);
  assert.equal((await get("/agent.js")).status, 200);
});

test("refuses path traversal, dotfiles, host config and tests", async () => {
  for (const p of ["/../package.json", "/..%2f..%2fpackage.json", "/%2e%2e/.env", "/../.env", "/.env", "/_headers", "/vercel.json", "/tests/smoke.js", "/..\\package.json"])
    assert.equal((await get(p)).status, 404, p);
});

test("only GET and HEAD are allowed", async () => {
  assert.equal((await get("/", "POST")).status, 405);
  assert.equal((await get("/", "HEAD")).status, 200);
});
