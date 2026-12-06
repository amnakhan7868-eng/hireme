# HirePilot AI: personal job agent

Static frontend (`web/`) + Supabase (Auth, Postgres, Storage, Edge Functions, Cron). No build step.

## What the agent does

| Job | How | Your part |
|---|---|---|
| **1. Master CV** | Builds one structured record of every role, achievement, project, training, award, publication and language from your CV text and uploaded PDF/DOCX files, then asks you questions to fill the gaps. Every tailored CV is cut from it. | Review it once; answer the gap questions. |
| **2. Find jobs** | Every morning (06:00 PKT) it searches ReliefWeb (UN agencies, INGOs, NGOs, governments), UN Careers/Inspira, UNDP, Workday sites (UNHCR + any company on Workday), RSS feeds (Mustakbil Pakistan, WHO, any feed you add), Google for Jobs via JSearch (LinkedIn, Indeed, Rozee and company sites), Greenhouse/Lever/Ashby company boards, Remotive and Arbeitnow. It filters by your keywords, locations and sectors, removes duplicates, tags the sector (UN, IFI, NGO, Government, Corporate, Startup) and scores each job against your master CV. | Pick sources once. For sites with no feed (World Bank, ADB, Impactpool, Devex, NJP, FPSC/PPSC…) the app lists links; paste good adverts and AI fills in the fields. |
| **3. Tailor** | For each vacancy: ATS-friendly CV (only your real facts), cover letter, ATS keyword check, and draft answers to the application form's screening questions (UN competency style for UN/NGO roles). Downloads as real-text PDFs. Batch mode prepares your top 5 matches. | Read and edit before using. |
| **4. Apply** | **Email applications:** the agent writes the email and attaches your CV and cover letter PDFs; it waits in the **Outbox** until you press *Approve & send*, then goes out from your own Gmail. **Portal applications** (Inspira, Workday, Oracle, Taleo…): you submit on the employer's site (logins, forms and CAPTCHAs there cannot be safely automated), using the prepared pack, then click *I've submitted it*. | One click to approve each email. |
| **5. Networking** | For each employer it opens LinkedIn people searches (recruiters, talent acquisition, HR, hiring manager) and a Google search of LinkedIn. For each person you add, AI writes a connection note (≤300 characters), a follow-up message and an email version. Emails go through the Outbox. | You send LinkedIn messages yourself (copy + paste). LinkedIn forbids automated messaging and restricts accounts that use it. |
| **6. Track & notify** | Every 30 minutes it reads your Gmail for job-related emails only (personal mail is never stored), matches each to the right application (same thread, sender domain or organisation name), moves the status forward (interview, assessment, offer, rejection), records interview dates, and alerts you in the app, on your desktop and in an optional daily summary email to yourself. LinkedIn messages and application updates are caught through LinkedIn's email notifications. | Turn on desktop notifications. |
| **7. Follow up** | After N days without a reply (default 7, at most 2 chasers) it drafts a follow-up in the same email thread and asks you to approve it; for portal applications it reminds you. It also reminds you of deadlines in the next 3 days, interviews tomorrow, and contacts who have not replied. For any recruiter email it can draft your reply. | Approve or edit. |

**Safety rules, enforced in the database (not just the UI):** the agent can only create *draft* emails; only you can approve one; editing an approved email sends it back to draft; only the server can mark an email sent, and a sent email cannot be changed; at most N emails per day (default 15); attachments must come from your own private folder; Gmail tokens are only readable by server code.

## Setup (about 45 minutes)

Requirements: Node.js 20 or newer. Everything else (Supabase CLI, Deno, test tools) is installed by `npm install` at pinned versions.

### 1. Supabase project
1. Create a project at supabase.com (the free tier is fine). Keep the database password it shows you. The *project ref* is the 20-letter code in the dashboard address after `/project/`.
2. Authentication > Providers > Email: keep Email on.
3. In this folder:
```
npm install
npx supabase login
npx supabase link --project-ref YOUR-PROJECT-REF
```

### 2. AI key (required: at least one)
The app works with any of these. Each takes about 2 minutes; each key is shown only once, so copy it straight away. Add more than one and the app automatically switches to the next when a free tier hits its daily limit.

| Provider | Get a key | Cost | `.env` line |
|---|---|---|---|
| Google Gemini | https://aistudio.google.com/app/apikey | free tier, no card | `GEMINI_API_KEY` |
| Groq | https://console.groq.com/keys | free tier, no card | `GROQ_API_KEY` |
| OpenRouter | https://openrouter.ai/settings/keys | free models (`openrouter/free`) | `OPENROUTER_API_KEY` |
| OpenAI | https://platform.openai.com/api-keys | paid | `OPENAI_API_KEY` |

Free tiers have daily limits and may use prompts to improve their models. For real CVs and emails, a paid key is the more private choice.

### 3. Gmail access (optional, Google Cloud, free)
Skip this step and the app still works: emails open in your own mail app from the Outbox (press *I've sent it* afterwards), and you update replies yourself in the Application Tracker.

1. Open https://console.cloud.google.com and create a project (any name, e.g. "HirePilot").
2. *APIs & Services > Library*: enable the **Gmail API**.
3. *Google Auth Platform > Overview*: configure the consent screen.
   - **Best for a personal app:** the **Personal** user type (https://console.cloud.google.com/auth/overview/personal), if your console offers it. Only the Google account that created the project can connect. There is no verification, no warning screen and no 7-day token expiry. This choice cannot be changed later.
   - Otherwise choose **External**, add your Gmail address as a test user, and then *publish* the app. While it stays in "Testing", Google expires the token every 7 days and you would have to reconnect weekly. Once published but unverified, you click through an "unverified app" warning once.
   - **Google Workspace** (company) accounts can use the **Internal** type. The Workspace admin may need to allow Gmail access.
4. *Data access*: add the scopes `.../auth/gmail.send` and `.../auth/gmail.readonly`.
5. *Clients > Create client > Web application*. Authorized redirect URI: `https://YOUR-PROJECT-REF.supabase.co/functions/v1/gmail-oauth`. Copy the client ID and secret.

### 4. Optional job-source keys
- **JSearch** (Google for Jobs, which includes LinkedIn, Indeed and Rozee listings): subscribe to the free BASIC plan (200 requests/month) of JSearch on RapidAPI and copy your key. The agent uses at most 3 requests a day.
- **ReliefWeb API**: the API needs an approved *appname*. Request one with the form at https://apidoc.reliefweb.int (ReliefWeb replies by email). Until then the agent uses ReliefWeb's public Pakistan RSS feed, which has the same listings but no organisation type.

### 5. Fill in and check `.env`
Copy `.env.example` to `.env` and fill it in (see the comments in the file). Make `CRON_SECRET` with:
```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
Then check everything without sending anything anywhere:
```
npm run env:check            # format checks; never prints a secret
npm run env:check -- --live  # sends a one-word test to each AI provider you set (and RapidAPI) to prove the keys work
```

### 6. Deploy (one command)
```
npm run deploy
```
This does the following, in order:
1. Re-checks `.env`.
2. Applies the database migrations (it may ask for the database password).
3. Sets the server secrets.
4. Deploys the 5 Edge Functions. Docker is not needed: they are bundled on Supabase's servers. `gmail-oauth` and `agent-cron` are deployed without JWT checks because Google and pg_cron call them; they are protected by a signed state token and by `CRON_SECRET`.
5. Writes `web/config.js` with the public anon key only.
6. Writes `supabase/cron.local.sql`, which is git-ignored because it contains your `CRON_SECRET`.

Then finish three steps by hand:
1. SQL Editor: paste `supabase/cron.local.sql` and Run, once. This turns on the inbox check every 30 minutes and the daily run at 06:00 Pakistan time. Then delete the file.
2. Authentication > URL Configuration: set *Site URL* to your `APP_URL` and add it to *Redirect URLs*.
3. Google Cloud: make sure the redirect URI matches the one `npm run deploy` printed.

To check the scheduled runs: `select * from cron.job_run_details order by start_time desc limit 10;`

### 7. Start
```
npm start                    # http://localhost:3000 (local only, same security headers as production)
```
### Put the website online (Vercel)
1. vercel.com → **Add New… → Project** → import this GitHub repository. Leave the framework as **Other**; `vercel.json` already sets the build (`node scripts/build-config.mjs`) and the output folder (`web`).
2. **Environment Variables** — only these two, both public:
   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | `https://YOUR-PROJECT-REF.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | the `sb_publishable_…` key (Supabase → Project Settings → API Keys) |

   Do **not** add the AI keys, Google keys, `CRON_SECRET` or the `sb_secret_` key to Vercel: they live in Supabase (set by `npm run deploy`), and the build refuses a secret key.
3. **Deploy**, then copy your site address (e.g. `https://hirepilot.vercel.app`) and:
   - in `.env` set `APP_URL=https://hirepilot.vercel.app` and run `npm run deploy -- --skip-db --skip-functions --yes`;
   - in Supabase → **Authentication → URL Configuration** set **Site URL** to it and add it to **Redirect URLs**.

Netlify and Cloudflare Pages work the same way (build command `node scripts/build-config.mjs`, publish folder `web`; headers come from `web/_headers`).

### 8. First run
1. **My Career Profile**: upload your CV (PDF/DOCX/TXT). The text is read in the browser. Fill in target roles and locations.
2. **Master CV**: press *Build*, then *Find gaps*, answer the questions, and review every section.
3. **Find Jobs > Search settings**: set keywords, locations and sectors, tick sources, *Save*, then *Run search now*.
4. **Settings**: *Connect Gmail* (only if you set up step 3).
5. **Apply**: open a strong match and generate the pack. Then either *Prepare email application* (and approve it in the **Outbox**) or apply on the portal and press *I've submitted it*.

## Job sources (checked live on 2026-12-01)
| Source | Covers | Needs |
|---|---|---|
| ReliefWeb | UN agencies, INGOs, NGOs, governments (Pakistan by default) | nothing (RSS); `RELIEFWEB_APPNAME` for the richer API |
| UN Careers / Inspira | UN Secretariat vacancies worldwide | nothing |
| UNDP (Oracle Recruiting) | UNDP vacancies | nothing |
| Workday | UNHCR by default; add any `host\|tenant\|site\|name`, e.g. a multinational's `*.myworkdayjobs.com` site | nothing |
| RSS | Mustakbil Pakistan (500 jobs), WHO, any job feed | nothing |
| JSearch | Google for Jobs (LinkedIn, Indeed, Rozee, company sites), country `pk` | `JSEARCH_API_KEY` |
| Greenhouse / Lever / Ashby | named company career boards (MNCs and startups) | board names |
| Remotive, Arbeitnow | remote and European jobs | nothing |

UN Careers, UNDP and Workday endpoints are public but undocumented, so they can change. When one source fails, the run log reports it and the other sources still run. No feed or open API was found for the World Bank, ADB, IOM, UNICEF, Impactpool, Devex or Rozee.pk. The app links to them under *Sites without a feed*, and UNjobs.org has discontinued its RSS feeds.

## Tests (no Supabase or PostgreSQL needed)
```
npm install
npm test                 # everything below
npm run test:db          # both migrations + 25 RLS / safety tests on in-memory PostgreSQL (PGlite)
npm run test:functions   # 22 Deno tests: parsers, MIME, inbox matching, search, send, sync, follow-ups (mocked Gmail/AI/job boards)
npm run test:web         # 29 browser checks in jsdom against a mocked Supabase client
npm run test:scripts     # 8 tests: .env checker (incl. service-key-in-browser guard) and the local server (path traversal, headers)
npm run lint             # Deno lint of the Edge Functions
npm run check:functions  # TypeScript check of all Edge Functions
npm run verify           # lint + type check + all tests (what CI runs, plus npm audit and a secret scan)
```
`scripts/test-db.sh` runs the same DB tests against a local PostgreSQL with psql.

## Security and privacy notes
- The anon key is public by design: RLS protects the data. The service-role key, AI key, Google secret and Gmail tokens live only on the server. Gmail tokens sit in a `private` schema that the browser cannot reach.
- The agent only reads email that looks job-related or matches a tracked application or contact. Everything else is skipped and never stored.
- Job adverts and emails are untrusted text passed to the AI. The worst they can do is skew a score, a draft or a status suggestion. Nothing is sent without your approval.
- Deleting your account removes all rows, all files and the Gmail token, and revokes Google access.
- Costs: each daily run makes about 5 scoring calls and up to 10 follow-up drafts, plus about 1 classification call per 8 job emails. With `gpt-4o-mini` that is cents per month. On free tiers (Gemini, Groq, OpenRouter) it costs nothing but is subject to daily limits.
