// Google redirects here after the user allows Gmail access. Deploy with --no-verify-jwt (Google sends no Supabase JWT);
// the signed, 15-minute "state" parameter proves which signed-in user started the flow.
import { isEmail, verifyState } from "../_shared/lib.ts";
import { adminClient, env, googleToken, oauthRedirect, stateSecret } from "../_shared/server.ts";

const back = (result: string) => {
  // Always return to the configured app address, never to a URL taken from the request (no open redirect).
  const app = env("APP_URL") || "http://localhost:3000";
  return new Response(null, { status: 302, headers: { Location: `${app.replace(/#.*$/, "")}#gmail=${encodeURIComponent(result)}` } });
};

Deno.serve(async (req) => {
  const u = new URL(req.url);
  if (u.searchParams.get("error")) return back(u.searchParams.get("error") === "access_denied" ? "cancelled" : "error");
  const st = await verifyState(u.searchParams.get("state") ?? "", stateSecret());
  const code = u.searchParams.get("code");
  if (!st?.uid || !code) return back("expired");
  try {
    const tok = await googleToken({ grant_type: "authorization_code", code, redirect_uri: oauthRedirect() });
    if (!tok.refresh_token) return back("no-refresh-token");
    const granted = String(tok.scope ?? "");
    if (!granted.includes("gmail.send")) return back("missing-permission");
    const prof = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${tok.access_token}` } }).then((r) => r.json());
    const email = String(prof.emailAddress ?? "").toLowerCase();
    if (!isEmail(email)) return back("error");
    const db = adminClient();
    const { error } = await db.rpc("gmail_token_set", { p_user: st.uid, p_email: email, p_refresh: tok.refresh_token, p_scope: granted });
    if (error) throw error;
    await db.from("profiles").update({ gmail_email: email }).eq("id", st.uid);
    return back("connected");
  } catch (e) {
    console.error(e);
    return back("error");
  }
});
