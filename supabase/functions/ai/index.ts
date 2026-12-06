// Supabase Edge Function: server-side AI proxy. AI keys never reach the browser.
// Uses whichever providers are configured (OPENAI_API_KEY, GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY; see _shared/llm.ts),
// falling back to the next one when a free tier runs out. Supabase verifies the caller's JWT before this runs.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { AiError, chatWithFallback } from "../_shared/llm.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Expose-Headers": "Retry-After" };
const HOURLY_LIMIT = 60;
const SYSTEM = "You are HirePilot, a career agent. NEVER invent qualifications, employers, achievements, dates or metrics that are not in the candidate data; if something is missing, ask the user for it. Be specific and concise. Plain text with short headings; no markdown symbols like ** or #.";
const reply = (b: unknown, status = 200, retryAfter?: number) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json", ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } });
const env = (k: string) => Deno.env.get(k) ?? "";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    // Client acts as the caller, so RLS applies to the usage table.
    const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
    const { data: u } = await sb.auth.getUser();
    if (!u?.user) return reply({ error: "Not signed in" }, 401);

    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await sb.from("ai_usage").select("id", { count: "exact", head: true }).gte("created_at", since);
    if ((count ?? 0) >= HOURLY_LIMIT) {
      // The window frees up one hour after the oldest request in it.
      const { data: oldest } = await sb.from("ai_usage").select("created_at").gte("created_at", since).order("created_at", { ascending: true }).limit(1).maybeSingle();
      const retryAfter = oldest ? Math.max(1, Math.ceil((Date.parse(oldest.created_at) + 3600_000 - Date.now()) / 1000)) : 3600;
      return reply({ error: `You have used all ${HOURLY_LIMIT} AI requests for this hour.`, code: "ai_hourly_limit", retry_after: retryAfter }, 429, retryAfter);
    }

    const { prompt, json } = await req.json();
    if (typeof prompt !== "string" || !prompt || prompt.length > 60000) return reply({ error: "Invalid prompt" }, 400);

    await sb.from("ai_usage").insert({});
    const r = await chatWithFallback({ system: SYSTEM, prompt, json: !!json, env });
    return reply(json ? { json: r.json, provider: r.provider } : { text: r.text, provider: r.provider });
  } catch (e) {
    if (e instanceof AiError) return reply({ error: e.message, code: e.status === 429 ? "ai_provider_limit" : "ai_failed", retry_after: e.retryAfter }, e.status, e.retryAfter);
    console.error(e);
    return reply({ error: "Unexpected error" }, 500);
  }
});
