// Local static server for web/ (no dependencies). Listens on 127.0.0.1 only, blocks path traversal and
// sends the same security headers as production (web/_headers). Usage: npm start  [PORT=3000]
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../web/", import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon" };
const HEADERS = {
  "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'", "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin", "Permissions-Policy": "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)",
  "Cross-Origin-Opener-Policy": "same-origin", "Cache-Control": "no-cache",
};
const HIDDEN = /(^|[\\/])(\.|_headers$|vercel\.json$|tests([\\/]|$))/; // never serve dotfiles, host config or tests

export function resolvePath(urlPath) {
  let p;
  try { p = decodeURIComponent(new URL(urlPath, "http://x").pathname); } catch { return null; }
  if (p.endsWith("/")) p += "index.html";
  const full = normalize(join(ROOT, p));
  if (!full.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep) || HIDDEN.test(full.slice(ROOT.length))) return null;
  return full;
}

const server = createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, HEADERS).end(); return; }
  const file = resolvePath(req.url ?? "/");
  try {
    if (!file || !(await stat(file)).isFile()) throw new Error("not found");
    const body = await readFile(file);
    res.writeHead(200, { ...HEADERS, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404, { ...HEADERS, "Content-Type": "text/plain" }).end("Not found");
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  server.on("error", (e) => {
    if (e.code === "EADDRINUSE") console.error(`Port ${PORT} is already in use: HirePilot (or another app) is probably already running at http://localhost:${PORT}.\nClose it, or start on another port:  PORT=3001 npm start  (then use that address as APP_URL).`);
    else console.error(e.message);
    process.exit(1);
  });
  server.listen(PORT, "127.0.0.1", () => console.log(`HirePilot running at http://localhost:${PORT}  (Ctrl+C to stop)`));
}
export { server };
