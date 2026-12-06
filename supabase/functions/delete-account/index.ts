// Permanently deletes the calling user: CV files in Storage, then the auth user (DB rows cascade).
// Uses the service-role key, which Supabase injects as SUPABASE_SERVICE_ROLE_KEY. Never expose it to the browser.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const reply = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const caller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
  const { data } = await caller.auth.getUser();
  if (!data?.user) return reply({ error: "Not signed in" }, 401);
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const id = data.user.id;
  // Revoke Gmail access at Google too (the stored token row is removed by the cascade below).
  const { data: tok } = await admin.rpc("gmail_token_get", { p_user: id });
  if (tok?.[0]?.refresh_token) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tok[0].refresh_token)}`, { method: "POST" }).catch(() => {});
  const { data: files } = await admin.storage.from("cvs").list(id, { limit: 1000 });
  if (files?.length) await admin.storage.from("cvs").remove(files.map((f) => `${id}/${f.name}`));
  const { error } = await admin.auth.admin.deleteUser(id);
  return error ? reply({ error: error.message }, 500) : reply({ ok: true });
});
