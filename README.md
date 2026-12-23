# Job Outreach Agent

A personal, local-first AI job-search assistant:

- Turns a job posting into structured data.
- Finds relevant people at the company **from public sources only**.
- Drafts outreach that's **grounded in your real profile**.
- Sends email through **your Gmail only after you approve it**.
- Tracks applications, outreach and follow-ups.

> It's a personal tool, not a bulk mailer.
> - Emails never go out without explicit approval, and there's a daily limit.
> - LinkedIn is manual-assist only.
> - Contact details are never made up, and every contact has a traceable source.

## Features
| Area | What it does |
|---|---|
| **Profile & Resume** | Upload a PDF, DOCX or TXT resume. Text is extracted locally, with optional AI-assisted import that you review item by item. You can edit skills, experience, projects, education, achievements and preferences. |
| **Add a job from a URL** | Paste the job posting URL only. Company, role, full JD and all details are extracted (ATS APIs → JSON-LD → page title/og tags → text rules → Gemini) and shown in a compact review before saving. If the URL can't be read, you get a clear error and a one-click switch to company + role + pasted JD. |
| **Outreach campaign** | One click per job: drafts a personalised LinkedIn connection note (within your account's invitation-note limit) and, for verified/confirmed addresses, an email, for every selected contact. A per-contact state machine then runs: connection pending → accepted → referral request → follow-ups, plus email sent → follow-ups, until reply / not interested / closed. LinkedIn steps are always done by you (copy, open profile, confirm). Emails are sent by the app via Gmail only after you approve and confirm each recipient. |
| **Job intelligence** | Paste a URL (Greenhouse, Lever, Ashby, career pages) or the JD text, and about 25 fields are filled in for review: title, company, responsibilities, required/preferred skills, tech stack, experience, seniority, work mode, location, salary, qualifications, education, benefits, apply URL and hiring contacts. Sources in order: ATS APIs → JSON-LD → section parsing and text rules → Gemini. Every AI value is checked against the JD text. Each field is labelled *In JD*, *Inferred* or *Not found* with a confidence score. The original JD is kept. Fetches respect robots.txt. LinkedIn, Naukri and Indeed are paste-only. |
| **Companies** | Deduplicated by domain and normalized name, and shared across jobs. |
| **Contact discovery** | Plugin sources: public LinkedIn profiles via a search API (no LinkedIn access), company team pages, engineering-blog authors, GitHub org members and contributors (company-affiliated only), conference/publication pages, the job posting, and an optional Hunter email lookup. Targets engineering managers, tech leads, senior engineers and SDE II/I. CEOs, CTOs, founders, HR and sales are excluded unless you opt in. Deduplicated by LinkedIn URL, email and name; re-running merges and never downgrades confirmed data. |
| **Email discovery** | Independent of LinkedIn results and works without any paid provider: the company domain is resolved automatically (job URL, JD, or web search), company directory pages (/team, /about, /people, /contact, /speakers…) are scanned, then company-wide and per-person web searches for published `@company-domain` addresses, plus team pages, blogs and GitHub. Strict domain and name attribution; nothing is guessed. Each contact without an email shows why. Hunter and Tomba are optional extras. |
| **Email verification** | Each email is labelled *Verified public* (published by the company on its own domain), *Public, unverified*, *Inferred pattern* (never sendable) or *Confirmed by you*. Only verified or confirmed emails of approved contacts can be sent to. |
| **Ranking** | Rule score (role priority, team match, seniority match, hiring responsibility, source reliability), optionally blended with Gemini relevance analysis. Each contact gets a readable reason. |
| **AI outreach** | Cold email, referral request, recruiter outreach, hiring-manager message, LinkedIn connection note, LinkedIn follow-up. Tone control, regenerate with instructions, full version history. |
| **Fact-check guardrail** | Flags invented relationships, numbers, technologies or names on every version, including your own edits. Approval is blocked until each flag is fixed or confirmed. |
| **Gmail** | OAuth with PKCE, `gmail.send` scope only, encrypted refresh token, per-send confirmation, daily limit, idempotent sending, safe handling of unknown outcomes. |
| **LinkedIn assist** | Copy the message, open the profile, mark it sent. No automation or scraping. |
| **Follow-ups** | Scheduled automatically when a message is sent (default 5 days). AI drafts get the same fact-check. Email follow-ups go as a reply in the original Gmail thread. Each one needs your approval. |
| **Applications** | Saved → Applied → Recruiter Contacted → Interviewing → Offer / Rejected / Withdrawn, with history and interviews. |
| **Dashboard** | KPIs, application pipeline, outreach funnel, due follow-ups, upcoming interviews. Filters: company, title, status, channel, date. |

## Stack
- **Frontend:** React 19 + Vite + Tailwind v4 + React Router
- **Backend:** Express 5
- **Database:** SQLite via better-sqlite3 + Knex
- **Validation:** Zod
- **AI:** Gemini, behind a provider interface
- **External services:** none paid

## Quick start
```bash
npm install
```
```bash
cp .env.example .env
```
Set `TOKEN_ENCRYPTION_KEY`, and optionally `GEMINI_API_KEY`, in `.env`. Then:
```bash
npm run dev
```
Open http://localhost:5173.

On Windows, see **[docs/SETUP.md](docs/SETUP.md)** for the full guide (Windows commands, every variable, troubleshooting). For sending email, see **[docs/GMAIL_SETUP.md](docs/GMAIL_SETUP.md)**.

For finding and reviewing people at a company (search provider and budget, Hunter/Tomba consent, targeting, review, and the sending switch), see **[docs/SETUP.md § 9](docs/SETUP.md#9-people-discovery-and-review-m7)**. Email sending is **off** unless `EMAIL_SENDING=enabled`.

| Command | What it does |
|---|---|
| `npm run dev` | API on `127.0.0.1:4000` and UI on `localhost:5173` |
| `npm run build` then `npm start` | One process on `localhost:4000`, serving the built UI |
| `npm test` | Server API/DB tests (in-memory, fake external services) and client unit tests |
| `npm run migrate` / `npm run migrate:status` | Apply pending migrations (also automatic on start) / list applied and pending |
| `npm run migrate:rollback:one` / `migrate:rollback:batch` | Preview a rollback; add `-- --yes` to run it (backup first). See docs/SETUP.md section 7 |

## Free-tier services and privacy
| Service | Cost | Notes |
|---|---|---|
| Gemini API (Google AI Studio) | Free tier, no card | Limits vary by model and change over time; see your project at aistudio.google.com/rate-limit. **On the free tier Google may use prompts to improve its products, and human reviewers may read them.** The app asks for consent before sending any profile data, and strips emails and phone numbers from resume text. |
| Gmail API | Free | Unverified personal OAuth apps in "Testing" mode need reconnecting every 7 days (see GMAIL_SETUP.md). |
| GitHub REST API | Free | 60 requests/hr without a token, 5,000 with a free token. |
| Web search (Tavily / Serper / Brave) | Optional; free credits vary (Tavily capped at 900 credits a month by default) | Needed for LinkedIn-profile and web discovery. See docs/SETUP.md. |
| Hunter.io / Tomba.io | Optional; limited free credits | Email-finder providers. Pattern guesses are labelled "inferred" and never sent to. |
| Greenhouse / Lever / Ashby job-board APIs | Free, public | |

**Known limitation:** without a search provider, discovery relies on company-owned pages and GitHub, which rarely list engineers at large companies. With one, expect several current engineers and managers per company. Their professional emails are usually *not* public, so many contacts will be LinkedIn-only unless you confirm an email yourself.

## Deployment
Local use needs nothing more than the Quick start. The one online deployment (docs/DEPLOYMENT.md, R1.4) is:
- the frontend on **Vercel Hobby**, with a same-origin API proxy;
- the backend container on **AWS EC2** behind Caddy (HTTPS);
- SQLite, resumes and sessions on an **EBS volume** at `/data`.

AI is off there (`AI_PROVIDER=none`), Gmail starts unconnected and email sending stays disabled. AWS resources cost
money once Free Tier credits or hours run out (about $12–13 a month; see the cost section). The repository prepares
the deployment, and the guide lists every manual AWS and Vercel step. Resume uploads are limited to 4 MB. The earlier
laptop + Cloudflare setup is kept for reference in docs/DEPLOYMENT_LAPTOP.md.

## Security model
- The API binds to `127.0.0.1` (`0.0.0.0` only inside the cloud container, behind the host allowlist and proxy secret).
- **Host-header allowlist** protects against DNS rebinding.
- **`X-Requested-With` header** is required on every write, which blocks CSRF.
- Also: strict CORS, Helmet (CSP), general and AI-endpoint rate limits.
- Zod validation on all input.
- SSRF guard on URL fetching (blocks private IPs).
- Logs are structured and redacted, with no bodies or query strings.
- OAuth tokens: AES-256-GCM at rest, never sent to the browser, access tokens kept in memory only.

## Project layout
```
server/src   config · db (knex, migrations, enums) · middleware · routes · services/<module> · repositories · ai (providers, prompts) · integrations (ats, github, google) · schemas · utils
client/src   api · components (layout, ui, shared) · context · hooks · lib · pages
docs/        SETUP.md · GMAIL_SETUP.md
```

For a complete end-to-end explanation (what, how and why for every module), read **[docs/PROJECT_GUIDE.md](docs/PROJECT_GUIDE.md)**.

See [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) for architecture decisions, module details and status.
