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
| **Job intelligence** | Greenhouse, Lever and Ashby public APIs → JSON-LD → page text → AI structuring (or keyword fallback). Fetches respect robots.txt. Paste-only for LinkedIn, Naukri and Indeed. Duplicate detection. |
| **Companies** | Deduplicated by domain and normalized name, and shared across jobs. |
| **Contact discovery** | Plugin sources: the job posting, company team/about pages, and GitHub org public members. AI-extracted names are kept only if they appear verbatim in the source. Manual add from LinkedIn profiles you looked up yourself. |
| **Verification** | `verified_public` / `user_provided` / `inferred` / `none`, plus approve/reject. Only approved contacts with a `verified_public` or `user_provided` email can be emailed. |
| **Ranking** | Transparent rule-based relevance (role, team, skills) with a readable reason. |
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

| Command | What it does |
|---|---|
| `npm run dev` | API on `127.0.0.1:4000` and UI on `localhost:5173` |
| `npm run build` then `npm start` | One process on `localhost:4000`, serving the built UI |
| `npm test` | Server API/DB tests (in-memory, fake external services) and client unit tests |
| `npm run migrate` / `npm run migrate:rollback` | Database migrations (they also run automatically on start) |

## Free-tier services and privacy
| Service | Cost | Notes |
|---|---|---|
| Gemini API (Google AI Studio) | Free tier, no card | Limits vary by model and change over time; see your project at aistudio.google.com/rate-limit. **On the free tier Google may use prompts to improve its products, and human reviewers may read them.** The app asks for consent before sending any profile data, and strips emails and phone numbers from resume text. |
| Gmail API | Free | Unverified personal OAuth apps in "Testing" mode need reconnecting every 7 days (see GMAIL_SETUP.md). |
| GitHub REST API | Free | 60 requests/hr without a token, 5,000 with a free token. |
| Greenhouse / Lever / Ashby job-board APIs | Free, public | |

**Known limitation:** free sources rarely surface recruiters at large companies. Expect to add many contacts yourself from LinkedIn. The app is built around that workflow.

## Security model
- The API binds to `127.0.0.1`.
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

See [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) for architecture decisions, module details and status.
