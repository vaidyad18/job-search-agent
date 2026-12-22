# PROJECT_CONTEXT

This file is the handoff document for resuming work in a new session. Keep it current after every milestone.

## Product
Personal AI job-outreach agent (inspired by Uplers' HAPPPY Agent). Flow:
1. Job URL or pasted job description → structured job.
2. Company → public contacts, with sources.
3. Ranking.
4. AI messages grounded in the user's profile, with a claim guardrail.
5. Approval → Gmail send, or LinkedIn copy-and-open (manual).
6. Tracking of applications, outreach and follow-ups.

## Hard rules
- Never fabricate contacts, URLs or emails. Every contact needs a `contact_sources` row.
- Inferred data is never marked as verified.
- Only `verified_public` and `user_provided` contacts that are approved can receive email.
- Never send without explicit approval. Daily limit defaults to 10. Never auto-send follow-ups.
- No LinkedIn scraping or automation. Respect robots.txt and terms of service. No bypassing of authentication or CAPTCHAs.
- The AI must not invent experience. The profile is the source of truth. Unsupported claims block approval.
- No paid services without discussing them with the user first. Mock data must be clearly labelled (`AI_PROVIDER=mock` exists for tests only).

## Architecture
- npm workspaces: `server/` (Express 5, ESM JavaScript) and `client/` (React 19, Vite 8, Tailwind v4, react-router 8).
- Backend layers: routes (zod `validate` middleware → `req.valid`) → services (business logic) → repositories (all Knex code) → SQLite.
- Env: `server/src/config/env.js`. Loads the root `.env` via `process.loadEnvFile` and validates it with zod.
- Logging: pino with redaction.
- Security middleware in `app.js`:
  - `hostGuard` (Host must be localhost)
  - `helmet`, CORS restricted to `CLIENT_ORIGIN`
  - rate limit (off in tests)
  - `csrfGuard` (writes need `X-Requested-With: job-agent`; the client axios instance sets it)
- Errors:
  - throw `AppError` / `badRequest` / `notFound` / `conflict` from `utils/errors.js`
  - ZodError → 400 `VALIDATION_ERROR` with details
  - SQLite UNIQUE violation → 409 `DUPLICATE`
- DB: `db/connection.js` exports `getDb()`. Pool size is 1, with pragmas `foreign_keys=ON`, WAL and `busy_timeout`. Migrations run on server start.
- Enums live in `db/enums.js`, the single source of truth for migrations, zod schemas and the UI.
- JSON columns are stored as text. Use `parseJsonFields` / `serializeJsonFields` from `repositories/helpers.js`.
- SQLite timestamps are UTC `YYYY-MM-DD HH:MM:SS`. The client parses them with `lib/format.js#parseDbDate`.
- Crypto: `utils/crypto.js` provides AES-256-GCM `encrypt`/`decrypt` using `TOKEN_ENCRYPTION_KEY` (64 hex characters).
- Normalisers in `utils/normalize.js`: company name, person name, URL, LinkedIn `/in/` profile, email.
- Client:
  - API modules in `src/api/*` (axios instance in `client.js` that normalises errors to `{status, code, message, details}`)
  - `useAsync` hook and `AsyncBoundary` for loading/error states
  - UI primitives in `components/ui/index.jsx`
  - Theme and Toast contexts
  - Dark mode via the `.dark` class
- Tests: vitest + supertest. Uses an in-memory DB with a migrate rollback/latest cycle before each test. `test/helpers.js#api` adds the CSRF header automatically.

## Database tables
- **Profile:** `profile` (single row), `profile_skills`, `profile_experiences` (work/internship), `profile_projects`, `profile_education`, `profile_achievements`, `resume_files`
- **Jobs:** `companies` (unique `normalized_name`, `domain`), `jobs` (unique `job_url_normalized`), `applications` (unique `job_id`), `application_status_history`, `interviews`
- **Contacts:** `contacts` (unique `company+linkedin_norm`, `company+email`), `contact_sources`, `job_contacts` (unique `job+contact`, with relevance and confidence scores)
- **Outreach:** `outreach` (unique `job+contact+channel`), `outreach_versions` (edit history), `message_claims` (guardrail), `outreach_events`, `followups` (unique `outreach+seq`), `email_messages` (unique `idempotency_key`, `gmail_message_id`)
- **System:** `user_settings` (key/JSON value; defaults in `settingsService`), `oauth_tokens` (encrypted refresh token), `oauth_states` (PKCE), `ai_requests`, `audit_log`

## Milestones
- [x] **M1 Foundation:**
  - workspaces, env, logger, security middleware, error handling
  - all migrations
  - settings API (daily limit, follow-up days, tone, signature)
  - dashboard summary counts, integrations status
  - app shell with sidebar, dark mode, Dashboard and Settings pages, placeholder routes
  - 11 tests
- [x] **M2 Profile & Resume:**
  - `/api/profile` routes:
    - `GET /` returns the full profile
    - `PATCH /basics`
    - generic `/:section` CRUD (skills, experiences, projects, education, achievements, driven by the `PROFILE_SECTIONS` registry in `schemas/profile.js`)
    - `POST /import` (merge or replace, dedupes)
    - `/resumes` (upload via multer to memory, magic-byte type check, saved as `data/uploads/resumes/<uuid>.<ext>`, text extracted locally; also download, activate, delete, and `POST /:id/extract`)
  - AI extraction:
    - requires the `ai_data_consent` setting (returns 412 `AI_CONSENT_REQUIRED` otherwise)
    - emails and phone numbers are extracted by local regex and redacted before the text goes to the AI
    - returns a proposal only; the UI review modal lets you untick items, then calls import
  - AI layer (`server/src/ai`):
    - `getAiProvider()` returns either `gemini` (REST, key sent in a header) or `mock` (tests only, with an `enqueue` queue)
    - `generateStructured({purpose, system, prompt, schema})` validates JSON output, retries once, and logs to `ai_requests` (no prompt content)
    - `generateText` for free-form generation
  - `patchOf(schema)` in `schemas/common.js`: **use it for every PATCH**, because zod 4 applies `.default()` values inside `.partial()` and would otherwise wipe fields
  - Client: Profile page (resume card, basics, skills chips, config-driven section editors in `pages/profile/sections.js`), reusable `Modal` and `FormFields`, AI consent toggle in Settings
  - 21 server tests
- [x] **M3 Job Intelligence:**
  - `POST /api/jobs/extract {url?, text?}` returns `{draft, steps, warnings, existing_job_id}` and never saves. Pipeline (`services/jobs/extractionPipeline.js`):
    1. restricted domains (LinkedIn, Naukri, Indeed, Glassdoor, Wellfound, Instahyre) → 422 `PASTE_REQUIRED`, never fetched
    2. ATS adapters in `integrations/ats/` (Greenhouse boards-api, Lever v0 postings, Ashby posting-api; add more in `ats/index.js`)
    3. `fetchPage` (robots.txt check, SSRF guard against private IPs, honest User-Agent, 3 MB cap)
    4. JSON-LD JobPosting
    5. Cheerio text extraction
    6. AI structuring (`ai/prompts/jobParsing.js`), or keyword fallback (`keywords.js`) when AI is unavailable
  - Guardrail: AI-reported skills are kept only if they appear literally in the description.
  - Tests use `utils/http.js#__setHttpTestDoubles({fetch, resolve})`.
  - `POST /api/jobs` runs one transaction:
    - company upsert (by domain, else normalized name; ATS and job-board domains are never used as company domains)
    - job insert (duplicate check on `job_url_normalized` or ATS id → 409 `DUPLICATE_JOB` with `details.job_id`)
    - application created with status `saved`, plus a history row
  - Endpoints: `/api/jobs` CRUD and `GET /:id/application`; `/api/companies` (list with counts, get, patch); `/api/applications` (list, filter, patch with status history, auto `applied_at` on "applied"); interviews (`POST /api/applications/:id/interviews`, `PATCH`/`DELETE /api/interviews/:id`).
  - Client: Jobs list (search and status filter), Add Job (URL or paste tabs → review form with extraction steps and warnings), Job detail (meta, skills, description, edit modal, `ApplicationEditor` sidebar), Applications page (status chips with counts, inline status change, detail modal with interviews and history).
  - 37 server tests
- [x] **M4 Companies & Contacts:**
  - Contacts API (`routes/contacts.js`): list (filters), manual create (`user_provided` + `approved` + a `manual` source row; 409 `DUPLICATE_CONTACT` on LinkedIn, email or GitHub match; 409 `POSSIBLE_DUPLICATE` on same name unless `force`), get (with sources and linked jobs), patch, `POST /:id/review`, delete.
  - Eligibility (`contactService.emailEligibility`): `can_email` requires an email, `verification_status ∈ {verified_public, user_provided}` and `review_status = approved`. An email the user edits becomes `user_provided`.
  - Discovery (`services/discovery`): source registry in `sources/index.js`, interface `{type, label, discover({job, company}) → {candidates, notes}}`.
    - `job_posting`: AI names, grounded verbatim; emails attributed to a named person by matching name tokens; role mailboxes become a "<Company> hiring inbox" contact; unattributable personal emails are only noted.
    - `team_page`: `/team`, `/about` and similar paths via robots-aware `fetchPage`; JSON-LD Person plus grounded AI; LinkedIn link taken only from the same card (`linkedInNear` with the other names on the page).
    - `github`: uses the company's org, or searches for one and accepts it only if the org website matches the company domain (then saves it); public members, max 15; members without a full name are skipped; only the email they made public.
    - New candidates are saved as `pending`. Merging into existing contacts adds a source and fills only blank fields.
    - Endpoints: `POST /api/jobs/:id/discover {sources}`, `GET /api/discovery/sources`.
  - Ranking (`services/contacts/ranking.js`): deterministic role weight, plus team-token and skill overlap, plus a technical-recruiter bonus. The reason is a readable string. Confidence comes from the source type. Stored in `job_contacts`, re-scored when a contact is edited.
  - Job contacts: `GET /api/jobs/:id/contacts` (`{linked (ranked, with sources), others}`), `POST` link, `DELETE` unlink.
  - Client: Discover Contacts (sources, run summary, ranked list with approve/reject/unlink, link other company contacts, manual add modal), Contacts list, Contact detail (sources with evidence, eligibility, linked jobs, edit/verify), Companies list, Company detail (editable website, LinkedIn, GitHub org).
  - **Never call `getDb()` inside a `db.transaction` callback.** The pool size is 1, so it deadlocks. Pass `trx` through.
  - 48 server tests
- [x] **M5 AI Outreach:**
  - `ai/prompts/outreach.js`:
    - `MESSAGE_SPECS` (allowed channels, intent, word or character limits), `TONES`
    - `buildFacts` produces numbered facts P1.., J1.., C1.. built only from the profile, the job, and the contact's name, title and department
    - the prompt asks the model to list claims with fact ids; it also has a banned-phrase list
  - Guardrail (`services/outreach/guardrail.js`, deterministic, re-runs on every version including user edits) flags:
    - phrases implying a relationship
    - numbers not found in the profile or job (comma-insensitive; meeting lengths and small counts ignored)
    - technologies not in the profile
    - capitalised names not found in any fact
    - AI claims citing a missing fact id
  - `lintMessage` gives non-blocking style warnings (banned phrases, length, missing subject).
  - `outreachService`:
    - `generate` (needs `ai_data_consent` and a non-empty profile; unique job+contact+channel → 409 `DUPLICATE_OUTREACH`), `regenerate` (tone and instructions, passes the previous draft), `edit` (new version, keeps identical dismissals, approved → draft), `restoreVersion`, `dismissClaim` (logs an event), `approve` (blocked while unsupported claims are open, email needs a subject, LinkedIn note ≤ 300 characters), `remove` (drafts only)
    - `get` includes versions, current-version claims, warnings, events, `other_outreach_to_contact` and `contact_eligibility`
  - Routes under `/api/outreach`: list (filters: status, channel, job, contact, company, search, from, to), `POST /generate`, `GET /:id`, `POST /:id/regenerate`, `PUT /:id/content`, `POST /:id/versions/:vid/restore`, `POST /:id/claims/:cid/dismiss`, `POST /:id/approve`, `DELETE /:id`.
  - Client:
    - `ComposeModal` (from Discover → Write message; channel, type and tone with role-based defaults)
    - Outreach Composer (editor, save/approve, regenerate, fact-check panel with "This is true", recipient eligibility, versions with restore, activity)
    - Outreach list with filters
    - `SendPanel` placeholder for M6/M7
  - 56 server tests
- [x] **M6 Gmail:** setup guide in `docs/GMAIL_SETUP.md`.
  - `integrations/google.js`: plain `fetch`, no googleapis dependency.
    - scopes: `openid email gmail.send`
    - PKCE S256, `access_type=offline`, `prompt=consent`
    - token exchange, refresh and revoke
    - MIME builder that strips CR/LF from headers and RFC 2047-encodes the subject
    - `gmailSend` sets `details.outcome` to `not_sent` or `unknown`
    - `__setGoogleFetch` for tests
  - `gmailService`:
    - status (`configured`, `connected`, `account_email`, `sent_today`, `daily_limit`)
    - `startAuth`: state + verifier encrypted in `oauth_states`, 10-minute TTL, single use
    - `handleCallback`: requires the `gmail.send` scope and a refresh token; stores the refresh token encrypted; email comes from the `id_token`
    - access token cached in memory only
    - `invalid_grant` deletes the token → `GMAIL_RECONNECT_REQUIRED`
    - disconnect revokes and deletes
  - `sendService.sendTrackedEmail` is the **only** path that sends mail:
    - re-checks eligibility
    - one transaction for the daily-limit count (`sending` + `sent` rows created today, local time) and the idempotency-key reservation
    - definite failure → row `failed`, key released (retry allowed)
    - unknown outcome → row stays `sending` and blocks resend until the user resolves it (`POST /api/outreach/:id/emails/resolve`)
  - `sendOutreach` requires an approved email, no open claims, and `confirm_to` equal to the recipient. On success: outreach `sent` + event + follow-up #1 due after `followup_interval_days`.
  - Routes: `/api/gmail` (`status`, `POST oauth/start`, `GET oauth/callback` → redirects to `CLIENT_ORIGIN/settings?gmail=…`, `POST disconnect`), `POST /api/outreach/:id/send`.
  - Client: `GmailCard` in Settings; `SendPanel` (blocker list, confirm dialog, email log with resolve buttons).
  - `followupRepository` (list/create/update/`closeOpen`, `addDays`) was added for M7.
  - 65 server tests
- [x] **M7 LinkedIn assist + Follow-ups:**
  - `outreachService.setStatus` (`POST /api/outreach/:id/status`), allowed transitions:
    - `approved → sent`: LinkedIn only (manual send); creates follow-up #1
    - `sent`, `replied`, `no_response`, `unsuccessful`: can move between each other (manual corrections)
    - `replied` or `unsuccessful` skip any open follow-ups
    - `outreach.next_followup_at` is kept equal to the earliest open follow-up (`syncNextDue`)
  - `POST /api/outreach/:id/followups` schedules another follow-up.
  - `followupService` (`/api/followups`):
    - list (`status=open|done|<status>`, `due=overdue|today|upcoming`, `channel`), get (with guardrail `flags` / `open_flags`)
    - `generate` (AI, needs consent, original message as context; email subject "Re: …")
    - `PATCH` (body, subject, due_date), dismiss flag (stored in `followups.dismissed_flags`, migration 6), approve (blocked by open flags)
    - `send`: email only, via `sendTrackedEmail` with idempotency key `followup:<id>` and the original Gmail `threadId`
    - `mark` (sent: LinkedIn only; completed; skipped with a reason)
  - Client:
    - `LinkedInPanel`: copy message, open profile in a new tab, "I sent it". No LinkedIn automation.
    - `TrackingPanel`: outcome buttons, follow-up list, schedule another.
    - Follow-ups page: Due now / Upcoming / Done tabs; editor modal with generate, edit, flags, approve, Gmail send with confirmation, LinkedIn copy/open/mark, skip, complete, reschedule.
  - Migration down functions must use raw `ALTER TABLE … DROP COLUMN`: knex's SQLite `dropColumn` rebuilds the table and breaks foreign keys.
  - 69 server tests
- [x] **M8 Dashboard:**
  - `GET /api/dashboard/summary` returns `{stats, pipeline[7], funnel[drafted, approved, sent, replied], dueFollowups (≤3 days ahead), upcomingInterviews}`.
  - Filters: `company_id`, `search`, `application_status`, `outreach_status`, `channel`, `from`, `to`. Job filters scope everything; outreach filters scope outreach-derived numbers; dates apply to each metric's own date.
  - Client: filter row, 11 KPI tiles linking to their pages, and the `BarList` component (single-hue CSS bars rendered as a table, so they're accessible; hover title) for the pipeline and funnel (with reply rate). Checked in light and dark mode and at 390px width.
  - 70 server tests
- [x] **M9 Hardening and docs:**
  - access log (method, path, status, ms only)
  - stricter 20/min rate limit on AI and fetch endpoints
  - `npm start` serves `client/dist` from Express (single port; set `CLIENT_ORIGIN=http://localhost:4000`)
  - theme script moved to `client/public/theme.js` so Helmet's CSP allows it; checked with no console errors
  - client unit tests (`client/src/lib/__tests__`)
  - `docs/SETUP.md` (Windows guide, env table, troubleshooting) and README rewritten
  - `GEMINI_MODEL` defaults to the `gemini-flash-latest` alias, because some sources report that Gemini 2.5 models were retired in Oct 2026 (unconfirmed)
  - `npm audit`: 0 vulnerabilities
  - totals: 70 server tests + 6 client tests

## Upgrade (2026-12-01): JD intelligence and engineering contact discovery
- **Root causes fixed:**
  - The AI prompt and `jobs` table covered only about 11 fields, and there was no section parsing or provenance.
  - Discovery had no search-engine source.
  - The role classifier mapped CTO → engineering manager.
  - Email had one coarse verification state.
- **Migration 7:**
  - New `jobs` columns: `original_description`, `responsibilities`, `qualifications`, `education_requirements`, `tech_stack`, `key_requirements`, `benefits`, `hiring_contacts` (JSON), `seniority_level`, `job_category`, `salary_min`/`salary_max`/`salary_currency`/`salary_period`, `field_meta` (JSON `{field: {status explicit|inferred|not_found, confidence, source}}`).
  - New `contacts` columns: `role_level`, `location`, `email_status`, `email_source_url`, `confidence_score`, `last_discovered_at`. These are plain strings with no CHECK constraint, so the table is never rebuilt.
  - Backfills `email_status` from `verification_status`.
- **JD pipeline** (`services/jobs/extractionPipeline.js`): per-field trust order is structured (ATS/JSON-LD, 0.95; html 0.7) → rules (`sections.js`, `facts.js`: salary/education/work mode/employment/location/company, 0.85) → AI grounded against the JD (0.8; factual fields need a verbatim evidence quote or value in the text, list items ≥60% word overlap, skills literal) → inferred classifications (AI 0.6, rules 0.55). AI prompt is `job-parse-v2`. The review form shows badges and marks user edits as `source: user`.
- **Contacts:**
  - `roles.js` `classifyLevel` assigns a `role_level` and priority:
    - P1: engineering manager, hiring manager, tech lead
    - P2: senior engineer, SDE II, engineer, recruiter, engineering director
    - P3: SDE I, talent acquisition
    - Excluded: executive, HR, sales/marketing
  - `role_category` is derived from the level.
  - Eligibility now uses `email_status ∈ {verified_public, user_confirmed}` + approved. `verification_status` now describes identity/profile verification.
  - `upsertDiscovered` only fills blanks, upgrades an email's status via `EMAIL_RANK`, and never replaces a different existing email.
- **Search** (`integrations/search`): providers tavily/serper/brave (Google CSE removed in M7.1); client-side spacing; `search.many` tolerates failures and stops after a 429; `__setSearchConfigured` test hook. `utils/http.js#requestJson` has a timeout and one retry on 429/5xx/network errors; sleeps are 0 in tests.
- **Sources** (`services/discovery/sources`):
  - `job_posting`: also uses `job.hiring_contacts`
  - `linkedin_search`: results only; current company required, "former/ex-" rejected
  - `team_page`
  - `blog`: JSON-LD/meta authors on `/engineering`, `engineering.<domain>`, etc.
  - `github`: members + contributors whose profile names the company
  - `web_search`: talks/publications, needs AI; person must appear near the company name
  - Email-status rules are in `discovery/email.js`. Optional Hunter lookup is in `integrations/hunter.js` (header auth, top 5 contacts).
- **Discovery service:**
  - Options: `include_excluded`, `email_lookup`, `ai_rank` (Gemini relevance blended 60/40 with the rule score; only public contact details + job, never the user's profile).
  - Excluded roles are dropped unless opted in.
  - Partial results are reported per source.
- **UI:** grouped job form with provenance badges and an "N of M fields filled" summary; job detail lists, salary and original JD; discovery table with role/email/LinkedIn filters, email badges, source links, relevance, options and "Rediscover & merge"; contact email status editable; Settings shows search/Hunter status.
- **Tests:** 87 server (new: `jdExtraction`, `discovery2`) + 6 client.

## Update (2026-12-01): 3-input job creation + provider-free email discovery
- **Add Job (`client/src/pages/jobs/AddJobPage.jsx`):**
  - Three inputs: company name, job role, JD. Optional "Fetch" from a URL calls `POST /api/jobs/fetch-description`, which runs the gather pipeline with no AI.
  - "Extract details" → `POST /api/jobs/extract {text, url?, company_name, title}`. The typed company and title are explicit with confidence 1 and source `user`.
  - Then a read-only summary with a "Not found" list, an optional "Edit details" (full `JobForm` with badges), and Save.
  - The job detail page's edit modal is unchanged.
- **Email discovery** (`services/discovery/emailFinder.js`, `sources/emailSearch.js`):
  - `email_search` always runs after people sources.
  - Company-wide and per-person queries (Tavily `include_raw_content`; other providers fetch up to 5 pages).
  - Only company-domain, non-generic addresses are kept.
  - Attribution by name pattern or proximity only; hiring mailboxes become an inbox contact.
  - Status: company-site source → `verified_public`, otherwise `public_unverified`.
  - Writes `contacts.email_search_note` / `email_searched_at` (migration 8). Discovery also notes "not run" for contacts with no email.
  - Team pages also read emails printed next to a person's name.
- **Providers:** `integrations/emailProviders/` holds `hunter` and `tomba` (optional, tried in order, best non-inferred result kept). Env: `TOMBA_API_KEY`, `TOMBA_API_SECRET`, `EMAIL_SEARCH_MAX_QUERIES` (10), `EMAIL_SEARCH_MAX_CONTACTS` (8); `SEARCH_MAX_QUERIES` default raised to 12. `search.many` accepts `{limit, raw}`.
- **LinkedIn queries:** 12+ role/seniority variations in priority order, plus the job's area and a team keyword.
- **Tests:** 97 server (new `simpleJobAndEmail.test.js`) + 6 client. The Tomba response parsing has not been checked against the live API.

## Update (2026-12-02): URL-only jobs, independent email discovery, outreach campaigns
- **Root cause of missing emails:** `email_search`, blog and GitHub sources require `company.domain`. The 3-input/paste flow created companies with no website, so email discovery returned early. Fixed by `services/companies/domainResolver.js#resolveCompanyDomain`:
  - Order: job URL root domain (must match the company name, not an ATS/job board) → JD mentions → search `"<Company>" official website`.
  - Saves `website`/`domain`/`domain_source` (migration 9). Runs offline at job save and with search at discovery start; the discovery response includes `domain`.
  - `companyService.upsert` sets `domain_source: provided`.
- **Email search (`sources/emailSearch.js`):**
  - Scans company directory paths directly (works with no search provider).
  - Per-person queries (3 each) first, then company-wide role/speaker/author/publication/careers queries.
  - Reads Tavily raw content or fetches up to 8 pages.
  - `designationNear` picks up titles next to names; the source type is `company_website` for company pages.
  - The first note line is a diagnostic summary. Defaults: `EMAIL_SEARCH_MAX_QUERIES` 16, `EMAIL_SEARCH_MAX_CONTACTS` 12.
- **URL-only jobs:**
  - `htmlExtract.parsePageTitle` handles "X at Acme", "Acme - X", "X | Acme Careers", "Job Application for X at Acme".
  - Lever/Ashby/Greenhouse without a company name → the hosted posting page's og:site_name/title is read.
  - The draft's `company.website` is guessed from the job URL only if the name matches.
  - UI: URL field → Extract job → review (company/role editable, required) → Save. On failure: an error plus "Paste the job description instead" (manual 3-input mode).
- **Campaigns** (migration 9: `campaigns`, `campaign_contacts`, `campaign_events`; `followups.kind` = followup|referral):
  - `services/campaigns/stateMachine.js`: states discovered, draft_ready, connection_pending, connected, referral_pending, referral_sent, email_sent, replied, not_interested, closed. `followup_due` is an effective state, computed when an open follow-up is due or a connection check is overdue.
  - `campaignService`: `view` (stats + rows + available contacts, with `sync` from outreach/follow-up/Gmail state), `prepare` (validates consent/profile/approved contacts, drafts a `linkedin_connection` outreach and/or an email outreach by role, skips email if already emailed for another job), `approveDrafts`, `start` (sends only ticked outreach ids whose recipients are confirmed in the request; stops at the daily limit), `action` (connection_sent, connection_accepted → referral draft via `followupService.schedule(kind referral)` + `generate`, prepare_referral, referral_sent (approve + mark sent + schedule next follow-up), replied/not_interested/close stop all channels), `sendEmail`.
  - Routes: `/api/jobs/:id/campaign` (GET, `/prepare`, `/approve-drafts`, `/start`), `/api/campaign-contacts/:id/action|send-email`.
- **Other changes:**
  - `outreachService.setStatus('sent')` no longer creates a message follow-up for `linkedin_connection`.
  - `followupService.schedule` never stacks open follow-ups.
  - Referral and contextual follow-up prompts; the job URL is added to the J facts.
  - Settings: `linkedin_note_limit` (200|300, default 200), `max_followups` (default 2).
- **UI:** `pages/campaign/CampaignPage.jsx` (stats, Start Outreach Campaign, per-contact LinkedIn (you send) / Email (app sends after approval) panels, start modal listing exact emails); "Outreach campaign" button on the job page.
- **Tests:** 107 server (new `campaign.test.js`, `urlJobAndDomain.test.js`) + 6 client.

## Current state (end of first build session, 2026-11-29)
All 9 milestones are implemented and tested. The MVP is feature-complete.

**Not yet verified against real services (no credentials in the build environment):**
- Gemini calls: the request format follows the REST `generateContent` docs; verify on first use.
- Google OAuth and Gmail sending: built from Google's documented endpoints and tested against a fake Google; do a first real send to yourself.
- GitHub and ATS APIs: tested with fakes.

**Possible next steps:**
- Frontend component tests (React Testing Library) for the composer and follow-up flows.
- More ATS adapters (SmartRecruiters, Workable), and an engineering-blog author source for discovery.
- Optional Gmail read-only scope for reply detection. It needs an extra, restricted scope; discuss with the user first.
- A CSV export of applications and outreach.
- Timezone-consistent interview time comparison: `scheduled_at` is stored as local `YYYY-MM-DDTHH:MM` and compared lexically with SQLite local time.

## Commands
- `npm run dev` (API on `127.0.0.1:4000`, UI on `localhost:5173` with an `/api` proxy)
- `npm test`
- `npm run migrate`
- `npm run migrate:rollback`
- `npm run build`

## Known issues / notes
- **`.npmrc` sets `ignore-scripts=true` on purpose.** better-sqlite3 13.x ships prebuilt binaries in `prebuilds/` and sets `"gypfile": false`, but `npm ci` (npm 10.9) reads package metadata from the lockfile, which doesn't store `gypfile`, so it runs `node-gyp rebuild`. That fails on Windows without a node-gyp-supported Visual Studio. With scripts ignored, the loader (`lib/binding.js`) uses `prebuilds/<platform>-<arch>.node`. No current dependency needs an install script. If one ever does, run `npm rebuild <pkg> --ignore-scripts=false`. Don't leave a compiled `node_modules/better-sqlite3/build/` lying around: the loader prefers it over the prebuilt binary.
- lucide-react has no brand icons (no LinkedIn logo). Use generic icons.
- Installed major versions are newer than older docs describe: zod 4, vitest 5, vite 8, react-router 8 (import from `react-router`, not `react-router-dom`), Express 5 (`req.query` is read-only, so use `req.valid`).
- Google OAuth apps left in "Testing" mode get refresh tokens that expire after 7 days. This is documented in `docs/GMAIL_SETUP.md`, along with the production/unverified option. The real Google flow has not been run here (no credentials); it is covered by tests with a fake Google.
- Gemini free tier: Google may use prompts to improve its products, and human reviewers may read them. The notice is shown in Settings next to the consent toggle.
- The real Gemini call has not been tested in CI because there is no key. The first real run should verify the model name and quota (`GEMINI_MODEL`).
- Scanned (image-only) PDFs yield no text. The UI warns about this and you fill the profile in manually.
- Pushing to GitHub was blocked (403, Claude GitHub App has no access to the repo). Commits are local until access is fixed.

## Update (2026-12-16): Milestone 1 — local Ollama provider
- `ai/providers/ollama.js`:
  - `/api/chat` via native fetch, with a JSON Schema in `format` (retries with `"json"` if the schema is rejected).
  - `num_ctx` is 4096 by default and is raised up to `OLLAMA_MAX_CTX` for long prompts.
  - Extraction (json and temperature ≤ 0.2) runs at temperature 0 with a fixed seed.
  - Error codes: `AI_UNAVAILABLE` (connection refused, 5xx, non-JSON body), `AI_TIMEOUT`, `AI_MODEL_NOT_FOUND`, `AI_REQUEST_REJECTED`, `AI_OUTPUT_TRUNCATED`, `AI_EMPTY_RESPONSE`.
  - `health()` reads `/api/tags`.
  - `local` is true only for loopback URLs.
- Gateway (`ai/index.js`):
  - Providers are `ollama` (default), `gemini` and `mock`.
  - zod schemas are converted to JSON Schema with `z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })` and passed as an optional `jsonSchema`; Gemini ignores it.
  - The optional `AI_FALLBACK=gemini` is used only on availability errors **and** when `ai_data_consent` is on.
  - Each provider call is logged in `ai_requests`.
  - New exports: `aiConsentSatisfied(settings)`, which replaces direct `ai_data_consent` checks in the services (local provider → no consent needed; mock counts as cloud); `aiInputLimit(n)`, used by prompt builders to trim source text; `aiHealth()`; and `__setAiProvidersForTest`.
- `GET /api/system/ai/health` and the Settings "AI provider" card (`components/shared/AiProviderCard.jsx`). The consent toggle is relabelled as cloud-only.
- Env: `AI_PROVIDER` (default `ollama`), `AI_FALLBACK`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_EMBED_MODEL`, `OLLAMA_NUM_CTX`, `OLLAMA_MAX_CTX`, `OLLAMA_NUM_PREDICT`, `OLLAMA_KEEP_ALIVE`, `OLLAMA_TIMEOUT_MS`, `OLLAMA_THINK`. Blank values for these keys mean "use the default".
- Bug fixes:
  - `search.query` now forwards `raw` (Tavily `include_raw_content`). Test hook: `__setSearchProvider`.
  - `extractContactDetails` no longer reuses a global regex with `.test()`, and no longer lists an email's domain as a website.
- Tests: `test/ollama.test.js` and `test/bugfixes.test.js`.
- The real Ollama calls have not yet been run against a live server.

## Update (2026-12-16): Oracle HCM extraction + JD-optional jobs
- `integrations/ats/oracle.js` (registered as `oracle_hcm`):
  - Matches `*.oraclecloud.com/hcmUI/CandidateExperience/{lang}/sites/{site}/job/{id}` (also `/apply`, `/requisitions/preview/{id}`).
  - Reads the public `recruitingCEJobRequisitionDetails` finder through `fetchJson`, so the SSRF guard applies.
  - Uses **External\*** fields only, never Internal\*. Company is left null because the API doesn't name the employer.
- Pipeline bridge `supplementFromOracle`: a JSON-LD page that links to an Oracle Candidate Experience site and shows the requisition id (e.g. the DirectEmployers `.jobs` site in the Cummins regression) reads that requisition.
  - The result is accepted only if the titles match.
  - It fills only missing fields and records `field_meta.source = 'oracle_hcm'`.
  - Disagreements become warnings ("Sources disagree on …") with low confidence.
- No migration: `jobs.source_type` stays within its enum. Oracle-only jobs are stored as `html`, and the real source is kept in `raw_extraction.source` and `field_meta`.
- JSON-LD fix: `occupationalCategory` CategoryCode objects (O*NET codes) are no longer stringified into `department: "[object Object]"`.
- JD-optional:
  - `POST /api/jobs` with only company and title works; seniority and category are inferred from the title (`field_meta` status `inferred`, source `title`).
  - Failed extraction returns `422 PASTE_REQUIRED` with `details.partial`.
  - `POST /api/jobs/:id/description` adds the JD later and fills only empty or title-inferred fields.
  - Discovery: the `job_posting` source skips with a note; LinkedIn search adds a "Technical Recruiter" query.
  - Outreach: `buildFacts` sets `jdAvailable`. The prompt adds `NO_JD_RULES`, and the guardrail flags requirement references ("your requirements", "perfect fit", …) when no JD is saved.
  - Campaign prepare no longer refuses jobs without a JD.
- Tests: `test/oracleAndNoJd.test.js`, with fixtures in `test/fixtures/oracle/` (trimmed real responses, with Internal\* fields replaced by sentinels).

## Update (2026-12-16): headless-browser fallback for JavaScript-rendered job pages

- Order in `extractionPipeline.gather()`: ATS adapters → static fetch (JSON-LD, then HTML, then Oracle bridge) → **browser render** (only if the description is still under 300 chars and `browserRenderingEnabled()`) → pasted text → 422 PASTE_REQUIRED with `partial` (JD-optional save).
- `server/src/services/jobs/browserRender.js` (playwright-core, no bundled browser). One shared headless Chromium, one render at a time, closed after `BROWSER_IDLE_CLOSE_MS` and on shutdown. A new isolated context per render (no cookies, no service workers, no downloads, no permissions); popups closed, dialogs dismissed; never clicks or submits.
- All browser traffic goes through `server/src/utils/egressProxy.js` (loopback proxy, `--proxy-bypass-list=<-loopback>`): host resolved once with the app resolver, private/loopback/link-local/multicast refused, socket pinned to the checked IP, ports 80/443 only, byte and connection budgets. Route rules also block IP-literal/localhost hosts, non-http(s) schemes, heavy resource types, subframe/off-site/non-GET navigations, >150 requests.
- Redirects: the browser never follows a top-level redirect itself (Playwright routes don't see redirect hops). Top-level documents are fetched server-side by `guardedGet` (one hop, pinned public IP, ports 80/443, TLS verified, no redirect following) and handed to the browser with `route.fulfill`. A 3xx target is validated first (http(s), port 80/443, no userinfo, no localhost/other IP literal, same site, public DNS); only then is it loaded as the next navigation (max 5). Refused targets receive zero requests. Cookie/Referer are forwarded only to the start page's origin; Authorization/Proxy-Authorization never. Subresource redirects (followed by the browser) are stopped by the proxy's per-render host allowlist (`allowHost`: only hosts the route handler approved).
- CAPTCHA/login pages and HTTP 401/403/407/429/451 → `browser_render: blocked` (never worked around).
- Provenance: `jsonld_rendered` / `html_rendered` field sources (0.95 / 0.7); Oracle fills stay `oracle_hcm`.
- Env: `BROWSER_RENDERING` (auto|off; tests default off), `BROWSER_EXECUTABLE_PATH`, `BROWSER_RENDER_TIMEOUT_MS`, `BROWSER_IDLE_CLOSE_MS`.
- Tests: `server/test/browserRender.test.js` (real-Chromium tests skip when no browser is found). `server/test/fixtures/browser/test-only-*.pem` is a throwaway self-signed leaf cert (CA:FALSE, serverAuth only) for `job-agent-test.invalid` plus the fake test hostnames as SANs, used only by those tests; not a production credential, never trust it anywhere.
- Static fetches (`server/src/utils/http.js`: `fetchPage`, `fetchJson`, `requestJson`, robots.txt) go through `guardedFetch`: `redirect: 'manual'`, each redirect target validated before it is requested (http(s), no userinfo, public address via `assertPublicUrl`, port 80/443 unless same host+port, max 5 hops), robots.txt of a new origin checked before following, and on an origin change only User-Agent/Accept/Accept-Language/Content-Type are forwarded (API keys in custom headers, Authorization and Cookie stay behind). 303 (and 301/302 after POST) become a body-less GET. `assertPublicUrl` also rejects `localhost`/`*.localhost` by name. Tests: `server/test/staticRedirects.test.js`. DNS-rebinding: `server/src/utils/netGuard.js` is the single place that resolves (`resolvePublicAddress`: one lookup, every answer must pass `isPublicAddress`, mixed answers refused, IPv4 preferred), checks addresses (BlockList of private/special IPv4 + IPv6 ranges incl. IPv4-mapped, NAT64, 6to4, Teredo) and connects (`pinnedRequest`: socket to the checked address, original hostname for Host/SNI/certificate check, TLS verification always on, no pooling). The static path (`guardedFetch` → `pinnedFetch`), the browser's top-level document fetch (`guardedGet`) and the egress proxy all use it; each redirect hop is resolved and pinned on its own. Tests: `server/test/dnsRebinding.test.js`. Remaining limits: one address per request (no fallback to a second answer); `assertPublicUrl` is a check only (it reserves nothing); Ollama/Gemini/Google use fixed configured endpoints via global fetch.
