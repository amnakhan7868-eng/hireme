# Security

## Reporting a problem
Please report suspected vulnerabilities privately to the repository owner (GitHub: *Security > Report a vulnerability*), not in a public issue.

## Secrets: where each one lives

| Secret | Stored in | Readable by | Rotate by |
|---|---|---|---|
| AI keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`) | Supabase function secrets (from `.env`) | Edge Functions only | Delete the key on the provider's key page, create a new one, `npm run deploy -- --skip-db --skip-functions` |
| `GOOGLE_CLIENT_SECRET` (optional) | Supabase function secrets | Edge Functions only | Google Cloud > Clients > reset secret, redeploy secrets |
| Gmail refresh tokens | `private.gmail_tokens` (no API access; server-only SQL functions) | Edge Functions via the service role | User: Settings > Disconnect Gmail (also revokes at Google). Everyone: myaccount.google.com/permissions |
| `CRON_SECRET` | Supabase function secrets + Supabase Vault | Edge Functions, pg_cron | New value in `.env`, `npm run deploy`, run the new `supabase/cron.local.sql` |
| `JSEARCH_API_KEY`, `RELIEFWEB_APPNAME` | Supabase function secrets | Edge Functions only | Provider dashboard, redeploy secrets |
| Supabase service-role key | Injected by Supabase into functions | Edge Functions only | Supabase > Project Settings > API |
| `SUPABASE_SECRET_KEY` (sb_secret_) | Your local `.env` only, as a reference; never uploaded, never in `web/` | You | Supabase > Project Settings > API Keys |
| Supabase anon key, project URL | `web/config.js` (generated at build time on Vercel from `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`) | Everyone (public by design) | Not secret: Row Level Security protects data |

Never committed: `.env`, `.env.*`, `web/config.js`, `supabase/cron.local.sql`, `supabase/.temp/` (see `.gitignore`). CI runs a gitleaks secret scan on every push. `npm run env:check` refuses a service-role key placed in `web/config.js`.

## Protections in place
- **Data isolation:** Row Level Security on every table and the storage bucket. Each user sees only their own rows and files (tested: `npm run test:db`).
- **Nothing sent without approval:** the database lets the agent create *draft* emails only. Only the signed-in user can approve. Editing an approved email returns it to draft. Only the server can mark an email sent, and a sent email is immutable. A per-user daily send cap applies.
- **Gmail:** minimal scopes (`gmail.send`, `gmail.readonly`). Tokens never reach the browser. OAuth `state` is HMAC-signed and expires in 15 minutes. The callback redirects only to the configured `APP_URL`. Only job-related email is stored.
- **Server endpoints:** JWT verification on user functions. A constant-time shared secret protects the cron endpoint. Rate limits cover AI (60 calls/hour/user) and agent actions (cool-downs).
- **Injection:**
  - Email header injection is blocked: CR/LF is stripped, and recipients are validated as exactly one address.
  - User-entered feed URLs are restricted to public `https` hosts (SSRF guard). Workday hosts must be `*.myworkdayjobs.com`.
  - Attachments must sit in the user's own storage folder.
- **Browser:**
  - Content-Security-Policy limits scripts to two pinned CDNs and the app itself, styles and fonts to Google Fonts (one display font, Instrument Serif), and network calls to Supabase. The animated background is a local WebGL shader (`web/aurora.js`), with no third-party script.
  - Every CDN script carries a Subresource Integrity hash. The PDF worker is hash-checked before it runs.
  - Hosting headers (`web/_headers` for Netlify/Cloudflare, `vercel.json` for Vercel) deny framing and set HSTS, nosniff, Referrer-Policy and Permissions-Policy.
  - All user, AI and email text is HTML-escaped before display.
- **Supply chain:** exact dependency versions and a lockfile, `npm audit` in CI, Dependabot for npm and GitHub Actions.

## Known limitations
- The CSP allows `'unsafe-inline'` scripts because the UI uses inline event handlers. SRI, output escaping and the host allow-list are the mitigations. Moving handlers to `addEventListener` would allow a strict CSP.
- Edge Functions answer CORS `*`. This is safe because authentication is a bearer token, not a cookie, but you can restrict it to `APP_URL` if you like.
- Free AI tiers (Gemini, Groq, OpenRouter) may use prompts to improve their models. CV and email text is sent to whichever provider answers; use a paid key for stricter privacy.
- Job adverts and emails are untrusted text that reaches the AI (prompt injection). At worst they skew a score, a draft or a suggested status, and every outgoing email still needs approval.
- UN Careers, UNDP and Workday endpoints are public but undocumented, and may change.
