// Runtime glue for the Edge Functions: env, Supabase clients, AI providers, Google OAuth/Gmail. Agent logic lives in agent.ts.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { b64url, signState } from "./lib.ts";
import { AiError, chatWithFallback, configured } from "./llm.ts";
import type { Ctx } from "./agent.ts";

export const env = (k: string) => Deno.env.get(k) ?? "";
export const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Expose-Headers": "Retry-After" };
export const reply = (b: unknown, status = 200, retryAfter?: number) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json", ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } });
export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

export const adminClient = () => createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });
export async function callerId(req: Request): Promise<string | null> {
  const c = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data } = await c.auth.getUser();
  return data?.user?.id ?? null;
}

export const SYSTEM = "You are HirePilot, a career agent. NEVER invent qualifications, employers, achievements, dates or metrics that are not in the candidate data; if something is missing, say so. Be specific and concise. Plain text with short headings; no markdown symbols like ** or #.";
/** One AI call through whichever providers are configured (OpenAI, Gemini, Groq, OpenRouter; see llm.ts).
 *  json=true returns a parsed object. Throws on failure (callers decide on fallbacks). */
export async function chat(prompt: string, json = false, fetchFn: typeof fetch = fetch): Promise<any> {
  const r = await chatWithFallback({ system: SYSTEM, prompt, json, env, fetch: fetchFn });
  return json ? r.json : r.text;
}
export const aiProviders = () => configured(env).map((p) => p.id);
export { AiError };

// ---------- Google OAuth (Gmail) ----------
export const GMAIL_SCOPES = "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly";
export const oauthRedirect = () => `${env("SUPABASE_URL")}/functions/v1/gmail-oauth`;
// The service-role key is a server-only secret that is always present; it doubles as the HMAC key for OAuth state.
export const stateSecret = () => env("OAUTH_STATE_SECRET") || env("SUPABASE_SERVICE_ROLE_KEY");
export async function gmailAuthUrl(uid: string): Promise<string> {
  if (!env("GOOGLE_CLIENT_ID") || !env("GOOGLE_CLIENT_SECRET")) throw new HttpError(503, "Gmail is not configured on the server (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).");
  const p = new URLSearchParams({
    client_id: env("GOOGLE_CLIENT_ID"), redirect_uri: oauthRedirect(), response_type: "code", scope: GMAIL_SCOPES,
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: await signState({ uid, n: b64url(crypto.getRandomValues(new Uint8Array(9))) }, stateSecret()),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}
export async function googleToken(params: Record<string, string>, fetchFn: typeof fetch = fetch): Promise<any> {
  const r = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID"), client_secret: env("GOOGLE_CLIENT_SECRET"), ...params }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error_description || j.error || `Google token error ${r.status}`) as Error & { code?: string }; e.code = j.error; throw e; }
  return j;
}

/** Builds the agent context for one user: service-role DB, network, AI and Google token exchange. */
export function makeCtx(uid: string, db = adminClient()): Ctx {
  return {
    db, uid, fetch, env, ai: (p: string, json?: boolean) => chat(p, json),
    today: new Date().toISOString().slice(0, 10),
    refreshGoogle: (refresh_token: string) => googleToken({ grant_type: "refresh_token", refresh_token }),
  };
}
