// AI providers behind one call. All four speak the OpenAI chat-completions format, so switching is configuration only.
// Whichever keys are set are used in AI_PROVIDER_ORDER (default: openai, gemini, groq, openrouter); if one fails
// (daily free-tier limit, outage, bad key) the next one answers. Pure module: env and fetch are injected (llm_test.ts).

export type Provider = { id: string; base: string; keyVar: string; modelVar: string; defaultModel: string; headers?: Record<string, string> };
export const PROVIDERS: Provider[] = [
  { id: "openai", base: "https://api.openai.com/v1", keyVar: "OPENAI_API_KEY", modelVar: "OPENAI_MODEL", defaultModel: "gpt-4o-mini" },
  // Google's alias always points at the current Flash model (model names change often).
  { id: "gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", keyVar: "GEMINI_API_KEY", modelVar: "GEMINI_MODEL", defaultModel: "gemini-flash-latest" },
  // llama-3.3-70b-versatile was retired by Groq on 2026-08-16; gpt-oss-120b is Groq's recommended replacement.
  { id: "groq", base: "https://api.groq.com/openai/v1", keyVar: "GROQ_API_KEY", modelVar: "GROQ_MODEL", defaultModel: "openai/gpt-oss-120b" },
  // openrouter/free routes to whichever free models are currently available.
  { id: "openrouter", base: "https://openrouter.ai/api/v1", keyVar: "OPENROUTER_API_KEY", modelVar: "OPENROUTER_MODEL", defaultModel: "openrouter/free", headers: { "X-Title": "HirePilot" } },
];

/** retryAfter: seconds until a retry can succeed, when a provider told us (sent to the browser so it can show a countdown). */
export class AiError extends Error { constructor(public status: number, message: string, public retryAfter?: number) { super(message); } }

/** Providers that have a key, in the configured order. */
export function configured(env: (k: string) => string): (Provider & { key: string; model: string })[] {
  const order = (env("AI_PROVIDER_ORDER") || "openai,gemini,groq,openrouter").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return order.map((id) => PROVIDERS.find((p) => p.id === id)).filter((p): p is Provider => !!p && !!env(p.keyVar))
    .map((p) => ({ ...p, key: env(p.keyVar), model: env(p.modelVar) || p.defaultModel }));
}

/** Pulls the first JSON object out of model text (free models sometimes wrap it in ``` fences or add a sentence). */
export function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(t); } catch { /* fall through */ }
  const start = t.indexOf("{");
  if (start < 0) throw new Error("no JSON object in reply");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(t.slice(start, i + 1));
  }
  throw new Error("unterminated JSON in reply");
}

export type ChatResult = { text: string; json?: unknown; provider: string; model: string };
/**
 * Sends one prompt, trying each configured provider in turn.
 * JSON mode asks for a JSON object (response_format) and retries once without it for providers/models that reject the flag.
 */
/** Seconds a provider asked us to wait (Retry-After, or Groq's x-ratelimit-reset-* like "7.66s" / "1m2s"). */
export function retryAfterSeconds(h: Headers): number | null {
  const ra = h.get("retry-after");
  if (ra && /^\d+(\.\d+)?$/.test(ra.trim())) return Number(ra);
  for (const k of ["x-ratelimit-reset-tokens", "x-ratelimit-reset-requests"]) {
    const m = (h.get(k) ?? "").match(/^(?:(\d+)m)?(\d+(?:\.\d+)?)s$/);
    if (m) return Number(m[1] ?? 0) * 60 + Number(m[2]);
  }
  return null;
}
const MAX_WAIT_S = 20; // a short, per-minute limit is worth waiting for; a daily limit is not

export async function chatWithFallback(
  opts: { system: string; prompt: string; json?: boolean; env: (k: string) => string; fetch?: typeof fetch; timeoutMs?: number; sleep?: (ms: number) => Promise<void> },
): Promise<ChatResult> {
  const list = configured(opts.env), f = opts.fetch ?? fetch;
  if (!list.length) throw new AiError(503, "AI is not configured: set at least one of OPENAI_API_KEY, GEMINI_API_KEY, GROQ_API_KEY or OPENROUTER_API_KEY.");
  const failures: string[] = [];
  // The first provider that hit a short (per-minute) rate limit: if all fail, wait as asked and retry it once.
  let retry: { p: (typeof list)[number]; wait: number } | null = null;
  let soonest: number | null = null; // shortest wait any rate-limited provider asked for
  let limited = 0;

  const attempt = async (p: (typeof list)[number]): Promise<ChatResult | null> => {
    const call = async (withFormat: boolean) => {
      const r = await f(`${p.base}/chat/completions`, {
        method: "POST", signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000),
        headers: { Authorization: `Bearer ${p.key}`, "Content-Type": "application/json", ...(p.headers ?? {}) },
        body: JSON.stringify({
          model: p.model,
          messages: [{ role: "system", content: opts.system + (opts.json ? " Reply with a single valid JSON object only, no other text." : "") }, { role: "user", content: opts.prompt }],
          ...(opts.json && withFormat ? { response_format: { type: "json_object" } } : {}),
        }),
      });
      return { r, body: await r.text() };
    };
    try {
      let { r, body } = await call(true);
      if (opts.json && r.status === 400 && /response_format|json/i.test(body)) ({ r, body } = await call(false));
      if (!r.ok) {
        failures.push(`${p.id} ${r.status}`);
        const wait = r.status === 429 ? retryAfterSeconds(r.headers) : null;
        if (r.status === 429) limited++;
        if (wait !== null) soonest = soonest === null ? wait : Math.min(soonest, wait);
        if (!retry && wait !== null && wait <= MAX_WAIT_S) retry = { p, wait: Math.max(1, Math.ceil(wait)) };
        return null;
      }
      const text: string = JSON.parse(body).choices?.[0]?.message?.content ?? "";
      if (!text.trim()) { failures.push(`${p.id} empty reply`); return null; }
      if (!opts.json) return { text, provider: p.id, model: p.model };
      try { return { text, json: extractJson(text), provider: p.id, model: p.model }; }
      catch { failures.push(`${p.id} invalid JSON`); return null; }
    } catch (e) { failures.push(`${p.id} ${(e as Error).name === "TimeoutError" ? "timeout" : "network error"}`); return null; }
  };

  for (const p of list) { const r = await attempt(p); if (r) return r; }
  if (retry) {
    const { p, wait } = retry as { p: (typeof list)[number]; wait: number };
    await (opts.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms))))(wait * 1000);
    const r = await attempt(p); if (r) return r;
  }
  const allLimited = limited > 0 && limited >= list.length;
  throw new AiError(allLimited ? 429 : 502,
    allLimited ? `Every AI service is at its free-tier limit right now (${failures.join(", ")}).` : `All AI providers failed (${failures.join(", ")}). Free tiers have daily limits: try later or add another provider's key.`,
    soonest !== null ? Math.max(1, Math.ceil(soonest)) : undefined);
}
