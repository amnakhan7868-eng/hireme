// HirePilot UI kit: notifications (with live retry countdowns), friendly errors, inline form validation,
// busy states, score rings, empty states and motion helpers. Loaded before agent.js and the main script;
// it only defines things, and uses the main script's helpers ($, esc, icon, S) at call time.

const reduceMotion = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);

// ======================= Errors that know when to retry =======================
class AppError extends Error { constructor(msg, o = {}) { super(msg); this.retryAfter = o.retryAfter || null; this.code = o.code || ""; this.status = o.status || 0; } }
/** Turns a supabase-js functions.invoke() error into an AppError carrying the server's retry_after. */
async function fnError(error) {
  let body = {}, status = 0, ra = null;
  try { status = error.context.status; } catch (e) {}
  try { body = await error.context.json(); } catch (e) {}
  ra = Number(body.retry_after) || null;
  if (!ra) { try { ra = Number(error.context.headers.get("Retry-After")) || null; } catch (e) {} }
  return new AppError(body.error || error.message || "The request failed.", { retryAfter: ra, code: body.code, status });
}
/** Supabase Auth hides waits inside text: "For security purposes, you can only request this after 37 seconds." */
const waitFromText = (t) => { const m = String(t || "").match(/after (\d+) seconds?/i); return m ? Number(m[1]) : null; };
const fmtWait = (s) => {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.ceil(s / 60); if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60), r = m % 60; return `${h} hour${h > 1 ? "s" : ""}${r ? ` ${r} min` : ""}`;
};
const clockIn = (s) => new Date(Date.now() + s * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const ERR_TITLE = { session: "Signed out", ai_hourly_limit: "AI limit reached", ai_provider_limit: "AI services are busy", cooldown: "Just a moment", auth_wait: "Too many attempts", ai_failed: "AI couldn't answer", setup: "One more step" };

// ======================= Notifications =======================
const T_ICON = {
  success: ["M20 6 9 17l-5-5"], error: ["c 12 12 10", "M12 8v4", "M12 16h.01"],
  warning: ["c 12 12 10", "M12 6v6l4 2"], info: ["c 12 12 10", "M12 16v-4", "M12 8h.01"],
};
const tIcon = (k) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${T_ICON[k].map((p) => { const a = p.split(" "); return a[0] === "c" ? `<circle cx="${a[1]}" cy="${a[2]}" r="${a[3]}"/>` : `<path d="${p}"/>`; }).join("")}</svg>`;
/** Guesses the kind from wording when a caller passes plain text (keeps old toast("...") calls meaningful). */
function kindOf(m) {
  const t = String(m || "").toLowerCase();
  if (/(fail|could not|couldn't|not sent|error|invalid|wrong|refused|denied|missing)/.test(t)) return "error";
  if (/(limit|try again|wait|cool|busy|blocked|no text found|first\b|before)/.test(t)) return "warning";
  if (/(saved|sent|added|updated|connected|deleted|copied|recorded|ready|prepared|found|marked|answers added|built)/.test(t)) return "success";
  return "info";
}
/**
 * Shows a notification. o: { type, title, retryAfter (s), timeout (ms), action: { label, run } }.
 * With retryAfter it counts down live and turns green when the wait is over.
 */
function notify(message, o = {}) {
  const box = document.getElementById("toast"); if (!box) return null;
  const type = o.type || kindOf(message);
  const el = document.createElement("div");
  el.className = `t t-${type}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  const wait = o.retryAfter ? Math.ceil(o.retryAfter) : 0;
  const when = wait ? (wait > 15 * 60 ? ` Try again in ${fmtWait(wait)} (around ${clockIn(wait)}).` : "") : "";
  el.innerHTML = `<span class="t-ic">${tIcon(type)}</span><div class="t-body">${o.title ? `<b>${esc(o.title)}</b>` : ""}<span>${esc(message)}${esc(when)}</span>${wait && wait <= 15 * 60 ? `<span class="t-cd">Try again in <time>${mmss(wait)}</time></span>` : ""}${o.action ? `<button type="button" class="t-act">${esc(o.action.label)}</button>` : ""}</div><button type="button" class="t-x" aria-label="Dismiss notification"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button><i class="t-bar"></i>`;
  const life = o.timeout ?? (wait && wait <= 15 * 60 ? (wait + 4) * 1000 : type === "error" ? 9000 : type === "warning" ? 8000 : 4500);
  el.style.setProperty("--life", life + "ms");
  let timer = null, left = life, started = Date.now();
  const close = () => { clearTimeout(timer); clearInterval(el._cd); el.classList.add("out"); setTimeout(() => el.remove(), reduceMotion() ? 0 : 220); };
  const arm = () => { started = Date.now(); timer = setTimeout(close, left); };
  el.querySelector(".t-x").onclick = close;
  if (o.action) el.querySelector(".t-act").onclick = () => { close(); o.action.run(); };
  el.addEventListener("mouseenter", () => { clearTimeout(timer); left -= Date.now() - started; el.classList.add("held"); });
  el.addEventListener("mouseleave", () => { el.classList.remove("held"); arm(); });
  if (wait && wait <= 15 * 60) {
    const end = Date.now() + wait * 1000, t = el.querySelector(".t-cd");
    el._cd = setInterval(() => {
      const s = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      if (s > 0) { t.querySelector("time").textContent = mmss(s); return; }
      clearInterval(el._cd); t.textContent = "You can try again now."; el.className = "t t-success"; el.querySelector(".t-ic").innerHTML = tIcon("success");
    }, 1000);
  }
  box.prepend(el);
  [...box.children].slice(4).forEach((x) => x.remove()); // at most 4 on screen
  arm();
  return el;
}
/** toast(text) or toast(error): errors with a wait get a countdown and a clear title. */
function toast(m, o) {
  if (m instanceof Error) {
    const ra = m.retryAfter || waitFromText(m.message);
    return notify(m.message, { type: ra || m.code === "setup" ? "warning" : "error", title: ERR_TITLE[m.code] || (ra ? "Please wait" : "Something went wrong"), retryAfter: ra, ...o });
  }
  return notify(m, o);
}

// ======================= Inline validation =======================
const RULES = {
  required: (v) => (String(v).trim() ? "" : "This field is required."),
  email: (v) => (!v.trim() || /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]{2,}$/.test(v.trim()) ? "" : "Enter a valid email, like name@example.com."),
  https: (v) => (!v.trim() || /^https:\/\/[^\s/]+\.[^\s]+/.test(v.trim()) ? "" : "Enter a full link that starts with https://"),
  linkedin: (v) => (!v.trim() || /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/.+/.test(v.trim()) ? "" : "Use a LinkedIn link, like https://www.linkedin.com/in/your-name"),
  min8: (v) => (v.length >= 8 ? "" : `Use at least 8 characters (${v.length} so far).`),
  min40: (v) => (!v.trim() || v.trim().length >= 40 ? "" : "Paste the full advert (at least a few sentences)."),
  notPast: (v) => (!v || v >= new Date().toISOString().slice(0, 10) ? "" : "This deadline has already passed."),
  range: (v, el) => { const n = Number(v), lo = Number(el.min), hi = Number(el.max); return v === "" || (n >= lo && n <= hi) ? "" : `Enter a number from ${lo} to ${hi}.`; },
};
/** Shows or clears the message under a field; wires aria-invalid / aria-describedby for screen readers. */
function fieldError(el, msg) {
  let e = document.getElementById("err_" + el.id);
  if (!e) { e = document.createElement("small"); e.className = "err"; e.id = "err_" + el.id; e.setAttribute("aria-live", "polite"); el.insertAdjacentElement("afterend", e); }
  e.textContent = msg; el.classList.toggle("invalid", !!msg); el.setAttribute("aria-invalid", msg ? "true" : "false");
  if (msg) el.setAttribute("aria-describedby", e.id); else el.removeAttribute("aria-describedby");
}
function checkField(el) { const msg = (el._rules || []).map((r) => RULES[r](el.value, el)).find(Boolean) || ""; fieldError(el, msg); return !msg; }
/**
 * validate({ fieldId: ["required","email"], ... }) -> true when all pass. The first bad field gets focus,
 * and each field re-checks itself as you type once it has shown an error (no nagging before that).
 */
function validate(spec) {
  let first = null;
  for (const [id, rules] of Object.entries(spec)) {
    const el = document.getElementById(id); if (!el) continue;
    el._rules = rules;
    if (!el._live) { el._live = true; el.addEventListener("input", () => { if (el.classList.contains("invalid")) checkField(el); }); el.addEventListener("blur", () => { if (el.value) checkField(el); }); }
    if (!checkField(el) && !first) first = el;
  }
  if (first) { first.focus(); first.scrollIntoView?.({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" }); return false; }
  return true;
}

// ======================= Busy states =======================
let WORKING = 0;
function working(d) { WORKING = Math.max(0, WORKING + d); document.body.classList.toggle("working", WORKING > 0); }
/** Runs f with the button in a loading state; errors become notifications (with retry countdowns when known). */
async function busyBtn(b, label, f) {
  const html = b && b.innerHTML;
  if (b) { b.disabled = true; b.setAttribute("aria-busy", "true"); b.innerHTML = `<span class="spin" aria-hidden="true"></span>${esc(label)}`; }
  working(1);
  try { return await f(); } catch (e) { toast(e instanceof Error ? e : new Error(String(e))); }
  finally { working(-1); if (b && b.isConnected) { b.disabled = false; b.removeAttribute("aria-busy"); b.innerHTML = html; } }
}

// ======================= Visual helpers =======================
/** Match score as a small ring: green from 75, blue from 50, amber below. */
function ring(score, label = "match") {
  const s = Math.max(0, Math.min(100, Math.round(score))), tone = s >= 75 ? "hi" : s >= 50 ? "mid" : "lo";
  return `<span class="ring ${tone}" style="--p:${s}" role="img" aria-label="${s}% ${label}" title="${s}% ${label}"><svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" pathLength="100" class="tr"/><circle cx="18" cy="18" r="15" pathLength="100" class="vl"/></svg><b>${s}</b></span>`;
}
/** Empty state with a clear next step instead of a bare "Nothing here". */
const empty = (ic, title, text, action = "") => `<div class="empty">${icon(ic)}<b>${esc(title)}</b><p>${esc(text)}</p>${action}</div>`;
/** Numbers on the dashboard count up once when you arrive (skipped for reduced motion). */
function countUp(root) {
  if (reduceMotion()) return;
  root.querySelectorAll("[data-count]").forEach((el) => {
    const to = Number(el.dataset.count), suf = el.dataset.suffix || "";
    if (!Number.isFinite(to) || to === 0) return;
    const t0 = performance.now(), dur = 700;
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(to * e) + suf; if (k < 1) requestAnimationFrame(step); };
    el.textContent = "0" + suf; requestAnimationFrame(step);
  });
}
/** Cards rise in, staggered, when you open a page (not on every redraw). */
function enterMain() {
  const m = document.getElementById("main"); if (!m || reduceMotion()) return;
  m.classList.remove("enter"); void m.offsetWidth; m.classList.add("enter");
  clearTimeout(enterMain.t); enterMain.t = setTimeout(() => m.classList.remove("enter"), 900);
}
/** Unread alerts in the tab title, like a mail app. */
function badgeTitle(n) { document.title = (n ? `(${n}) ` : "") + "HirePilot"; }

// ======================= Theme: system / light / dark, with a circular reveal =======================
const THEME_KEY = "hp-theme";
const effectiveTheme = () => document.documentElement.dataset.theme || (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
function themeBtn() {
  const d = effectiveTheme() === "dark", label = `Switch to ${d ? "light" : "dark"} mode`;
  return `<button type="button" class="theme-btn" onclick="toggleTheme(event)" aria-label="${label}" title="${label}">${icon(d ? "sun" : "moon")}</button>`;
}
function syncThemeUI() {
  document.querySelectorAll(".theme-btn").forEach((b) => { b.outerHTML = themeBtn(); });
  const sel = document.getElementById("theme_sel"); if (sel) sel.value = document.documentElement.dataset.theme || "system";
  const meta = document.querySelector('meta[name="theme-color"]:not([media])') || Object.assign(document.head.appendChild(document.createElement("meta")), { name: "theme-color" });
  meta.content = effectiveTheme() === "dark" ? "#0b0d12" : "#f3f1ec";
}
/** mode: "light" | "dark" | "system". origin: {x,y} in viewport pixels for the reveal (defaults to the centre). */
function setTheme(mode, origin) {
  const root = document.documentElement;
  const apply = () => {
    if (mode === "system") delete root.dataset.theme; else root.dataset.theme = mode;
    try { if (mode === "system") localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, mode); } catch (e) {}
    syncThemeUI();
  };
  if (!document.startViewTransition || reduceMotion()) { apply(); return; }
  const x = origin ? origin.x : innerWidth / 2, y = origin ? origin.y : innerHeight / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.classList.add("theme-vt");
  const vt = document.startViewTransition(apply);
  vt.ready.then(() => root.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] }, { duration: 560, easing: "cubic-bezier(.2,.75,.2,1)", pseudoElement: "::view-transition-new(root)" })).catch(() => {});
  vt.finished.finally(() => root.classList.remove("theme-vt"));
}
/** The sun/moon button: flips to the opposite of what you see now, revealing from the button. */
function toggleTheme(ev) {
  const b = ev && ev.currentTarget, rc = b && b.getBoundingClientRect();
  setTheme(effectiveTheme() === "dark" ? "light" : "dark", rc ? { x: rc.left + rc.width / 2, y: rc.top + rc.height / 2 } : null);
}
// Keep the toggle's icon right when the system theme changes while following the system.
if (window.matchMedia) matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => { if (!document.documentElement.dataset.theme) syncThemeUI(); });

// ======================= Server calls that survive an expired or revoked session =======================
let SESSION_ENDING = false;
/** Tells the user once, then returns them to the sign-in screen. */
function sessionEnded() {
  if (SESSION_ENDING) return; SESSION_ENDING = true;
  notify("Your session has ended (you may have signed out on another device). Please sign in again.", { type: "warning", title: "Signed out", timeout: 7000 });
  setTimeout(async () => { try { await sb.auth.signOut({ scope: "local" }); } finally { SESSION_ENDING = false; } }, 1200);
}
/**
 * Calls an Edge Function. If the server says the session is not valid (401), refresh the session once and retry;
 * if it is still refused, the user is signed out with a clear message. Other errors keep their retry time.
 */
async function invokeFn(name, body) {
  let r = await sb.functions.invoke(name, { body });
  if (!r.error) return r.data;
  let e = await fnError(r.error);
  if (e.status === 401) {
    let refreshed = false;
    try { const { error } = await sb.auth.refreshSession(); refreshed = !error; } catch (x) {}
    if (refreshed) { r = await sb.functions.invoke(name, { body }); if (!r.error) return r.data; e = await fnError(r.error); }
    if (e.status === 401) { sessionEnded(); throw new AppError("Your session has ended. Please sign in again.", { code: "session", status: 401 }); }
  }
  throw e;
}

// ======================= Phone navigation: top bar, bottom tabs, "More" sheet =======================
const TABS = [["Dashboard", "Home", "grid"], ["Find Jobs", "Jobs", "search"], ["Apply", "Apply", "send"], ["Outbox", "Outbox", "inbox"]];
const MORE = [["Job search", ["Master CV", "Networking", "Application Tracker"]], ["Tools", ["AI CV Optimizer", "Cover Letter Generator", "Interview Coach", "LinkedIn Optimizer", "Career Growth Advisor"]], ["Account", ["My Career Profile", "Settings"]]];
/** Creates a phone-nav container once. The top bar goes FIRST in #app (so it can stick to the top); others go last. */
const ensureEl = (id, tag, first) => { let e = document.getElementById(id); if (!e) { e = document.createElement(tag); e.id = id; const app = document.getElementById("app"); if (first) app.prepend(e); else app.appendChild(e); } return e; };
function mobileNav() {
  if (!document.getElementById("app")) return;
  const cur = VIEWS[view], unread = S.notes.filter((x) => !x.read).length, ob = S.outbox.filter((o) => ["draft", "approved", "failed"].includes(o.status)).length;
  const top = ensureEl("mtop", "header", true), tabs = ensureEl("mtabs", "div"); // a div, not <nav>: the desktop sidebar styles target nav elements
  tabs.setAttribute("role", "navigation"); tabs.setAttribute("aria-label", "Main (mobile)");
  top.innerHTML = `<button type="button" class="mt-brand" onclick="go('Dashboard')" aria-label="HirePilot, go to Home"><span class="logo">${icon("send")}</span>HirePilot</button>
 <button type="button" class="icon-btn" onclick="go('Alerts')" aria-label="Alerts${unread ? `, ${unread} unread` : ""}"${cur === "Alerts" ? ' aria-current="page"' : ""}>${icon("bell")}${unread ? `<b>${unread}</b>` : ""}</button>${themeBtn()}`;
  const inMore = !TABS.some((t) => t[0] === cur) && cur !== "Alerts";
  tabs.innerHTML = TABS.map(([v, l, ic]) => `<button type="button" class="mtab${cur === v ? " on" : ""}"${cur === v ? ' aria-current="page"' : ""} onclick="go('${v}')"><span class="mt-ic">${icon(ic)}${v === "Outbox" && ob ? `<b>${ob}</b>` : ""}</span>${l}</button>`).join("")
    + `<button type="button" class="mtab${inMore ? " on" : ""}" id="mt-more" onclick="openMore()" aria-haspopup="dialog" aria-expanded="false"${inMore ? ' aria-current="page"' : ""}><span class="mt-ic">${icon("menu")}</span>More</button>`;
}
let MS_KEY = null;
function openMore() {
  const s = ensureEl("msheet", "div"), cur = VIEWS[view];
  s.innerHTML = `<div class="ms-backdrop" onclick="closeMore()"></div><div class="ms-panel" role="dialog" aria-modal="true" aria-labelledby="ms-title">
 <div class="ms-handle" aria-hidden="true"></div><div class="ms-head"><h2 id="ms-title">All pages</h2><button type="button" class="icon-btn" aria-label="Close" onclick="closeMore()">${icon("x")}</button></div>
 ${MORE.map(([g, vs]) => `<div class="ms-group">${g}</div><div class="ms-grid">${vs.map((v) => `<button type="button" class="ms-tile"${cur === v ? ' aria-current="page"' : ""} onclick="closeMore();go('${v}')"><span class="ti">${icon(VIEW_ICON[v])}</span>${v}</button>`).join("")}</div>`).join("")}
 <button type="button" class="ms-signout" onclick="closeMore();signOut()">${icon("logout")}Sign out</button></div>`;
  s.hidden = false; document.body.style.overflow = "hidden";
  document.getElementById("mt-more")?.setAttribute("aria-expanded", "true");
  requestAnimationFrame(() => requestAnimationFrame(() => s.classList.add("open")));
  (s.querySelector(".ms-tile[aria-current]") || s.querySelector(".ms-tile"))?.focus({ preventScroll: true });
  MS_KEY = (e) => {
    if (e.key === "Escape") closeMore();
    if (e.key === "Tab") { // keep focus inside the sheet
      const f = [...s.querySelectorAll("button")], a = f[0], z = f[f.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    }
  };
  document.addEventListener("keydown", MS_KEY);
  // swipe down on the sheet to close it
  const panel = s.querySelector(".ms-panel"); let y0 = null, dy = 0;
  panel.addEventListener("touchstart", (e) => { if (panel.scrollTop <= 0) { y0 = e.touches[0].clientY; dy = 0; panel.style.transition = "none"; } }, { passive: true });
  panel.addEventListener("touchmove", (e) => { if (y0 === null) return; dy = Math.max(0, e.touches[0].clientY - y0); panel.style.transform = `translateY(${dy}px)`; }, { passive: true });
  panel.addEventListener("touchend", () => { if (y0 === null) return; panel.style.transition = ""; panel.style.transform = ""; y0 = null; if (dy > 90) closeMore(); });
}
function closeMore() {
  const s = document.getElementById("msheet"); if (!s || s.hidden) return;
  s.classList.remove("open"); document.body.style.overflow = "";
  if (MS_KEY) { document.removeEventListener("keydown", MS_KEY); MS_KEY = null; }
  const more = document.getElementById("mt-more"); more?.setAttribute("aria-expanded", "false");
  setTimeout(() => { s.hidden = true; s.innerHTML = ""; }, reduceMotion() ? 0 : 300);
  more?.focus({ preventScroll: true });
}
