# HAPPPY Agent: Reverse Engineering, Repository Audit and Roadmap

Date: 2026-12-16. Status: audit only. No application code, database, packages or environment were changed while writing this.

This document has seven parts:

1. HAPPPY Agent feature research (public information only)
2. Existing repository audit
3. Feature comparison and gap analysis
4. Proposed architecture
5. AI recommendations that fit the hardware
6. Milestone roadmap (6a: M6 end-to-end validation)
7. Risks, assumptions and open questions

Evidence labels used throughout:

- **[Confirmed]**: stated on a public HAPPPY / Uplers page that was read for this document (sources below). It is still the vendor's own claim, and nobody tested it.
- **[Advertised]**: marketing claims, testimonials or figures that could not be checked independently.
- **[Ours]**: our own interpretation or proposed implementation.
- For this repository: **Verified by reading code** means the code was read. **Tested** means tests exist in the repo. Those tests were **not executed** during this audit, because `node_modules` is absent and installing packages was out of scope.

---

## 1. HAPPPY Agent feature research

### 1.1 Sources read (16 Dec 2026)

| Source | What it gave |
|---|---|
| `happpyagent.ai` (landing page, "How it works", Trust & safety, FAQ, pricing) | Workflow, Gmail/LinkedIn behaviour, limits, how emails are found, the "doesn't apply for you" stance |
| Chrome Web Store listing "Happpy Agent" (Uplers Solutions pvt ltd, v3.11.0, updated 25 Nov 2026, about 4K users, 3.9★ from 8 ratings) | Extension features: referral agent on a job posting, Tailor Resume, job matching |
| LinkedIn company page "HAPPPY Agent" (1–10 employees, Ahmedabad) | Positioning: "runs on any job, finds the right people, introduces you, follows up"; "free until first positive response"; plans from ₹999/month |
| Search-result snippets (Instagram, LinkedIn posts, YouTube) | Pricing variants (₹99 trial, $3.99 trial), testimonials |

The vendor's own wording is inconsistent in places. For example, the trial is capped at "4 jobs a day" in one section and the FAQ says "we cap outreach at 10 jobs a day". Pricing appears as $3.99, ₹99 and ₹999/month. Treat all figures as marketing.

### 1.2 Observed product workflow

1. The user starts a trial and connects **Gmail** (OAuth) and **LinkedIn**.
2. The user picks a job on LinkedIn, Indeed, Greenhouse, Lever or "any ATS", via the Chrome extension, the mobile app's "Ask for Referral" share button, or a pasted job link. **[Confirmed]**
3. The agent identifies recruiters, hiring managers and relevant peers at the company. **[Confirmed]**
4. It looks up their work email "typically on the company domain, using trusted third-party B2B data providers. We prioritise verified work addresses. Accuracy can vary." **[Confirmed]** We cannot use these providers for free.
5. It writes a personalised referral request from the user's resume and LinkedIn profile, then:
   - sends it **from the user's own Gmail** (the mock-up shows the resume PDF attached);
   - sends a **LinkedIn connection request with a note**, and messages. **[Confirmed]**
6. It follows up on days and hours the user chooses (for example "Tue to Thu, 10 to 11:30 AM"). Higher plans auto-follow-up "every 2 days". **[Confirmed]**
7. It reads **only replies to the messages it sent**, on both Gmail and LinkedIn. **[Confirmed]**
8. It drafts answers to recruiter questions (relocation, notice period, salary) **from the user's profile**, with "Check with me first" / "Edit reply" controls. **[Confirmed in the mock-up]**
9. It deliberately does **not** auto-apply. The reasoning: applying before a referral link arrives can kill the referral. **[Confirmed]**

### 1.3 Feature-by-feature classification

| Feature | Public status | Notes / our interpretation |
|---|---|---|
| Job discovery and matching | **[Confirmed]** extension lists "Job matching and recommendations"; the landing mock-up shows a "Jobs for you" list. **[Advertised]** quality | **[Ours]** No feed of their own ("We are not a job board"). Matching most likely means scoring profile against JD. We can do this with ATS board APIs plus local scoring. |
| Candidate profile and resume understanding | **[Confirmed]** messages are "written from your resume and LinkedIn"; profile stores relocation, notice period and expected salary | **[Ours]** Our profile lacks the preference fields (notice period, compensation, relocation, work authorisation). |
| Resume tailoring | **[Confirmed]** "Tailor Resume" in the extension | **[Ours]** Grounded tailoring that only reorders and selects existing profile content; never adds claims. |
| Company and employee discovery | **[Confirmed]** "identify employees at the company who may be able to refer you" | Method undisclosed apart from B2B data providers for email. |
| Referral-contact selection | **[Confirmed]** "recruiters, hiring managers and peers" | **[Ours]** Matches our role-priority ranking. |
| Recruiter / hiring-manager discovery | **[Confirmed]** | Same as above. |
| Work-email discovery | **[Confirmed]** third-party B2B providers, "accuracy can vary" | **[Ours]** Free path: only public, company-domain addresses with provenance; optional free-tier finders; never send to guessed addresses. |
| Personalised outreach | **[Confirmed]**; user "review[s] and edit[s] every one before it goes out" (FAQ) | The FAQ also says outreach goes out "on a randomised schedule" and offers "auto follow-ups". How approval works for follow-ups is **not verified**. |
| Email sending from the user's address | **[Confirmed]** via Gmail OAuth | **[Ours]** Already implemented with the `gmail.send` scope. |
| Resume attachment | **[Advertised]** (seen in the mock-up only) | **[Ours]** Possible with `gmail.send` using multipart MIME. |
| LinkedIn connection requests and messages | **[Confirmed]** automated by them | **Out of scope for us.** We provide manual copy-and-open assistance only. |
| Follow-ups on a schedule | **[Confirmed]** | **[Ours]** Scheduler drafts follow-ups; sending still needs explicit approval. Optional "approved + send window" mode. |
| Reply tracking | **[Confirmed]** reads replies to agent-sent messages; mobile notifications | **[Ours]** Needs a Gmail read scope (restricted). Start with manual marking, then an opt-in thread poll. |
| Answering recruiter questions | **[Confirmed in the mock-up]** | **[Ours]** Reply assistant: drafts from profile preferences; never sends on its own. |
| Direct job applications / autofill | Extension related-items text mentions autofill, but the landing page says "HAPPPY doesn't apply for you… we stopped". **Conflicting**, so treat as not offered. | **[Ours]** Do not auto-apply. Track applications manually, and warn "wait for the referral link before applying". |
| Application tracking | **[Confirmed]** "track applications" (extension), "Track referral replies" (app) | **[Ours]** Already implemented (applications plus history). |
| Daily caps / safe limits | **[Confirmed]** 4 jobs/day on the trial, 8 paid (elsewhere 10); randomised schedule | **[Ours]** Already have a daily email cap. Add a per-job contact cap. |
| Security claims | **[Confirmed as claims]** AES-256, OAuth 2.0, token deleted on disconnect | **[Ours]** Already: AES-256-GCM refresh token, revoke on disconnect. |
| Outcome stats (717 interviews in 7 days, 3.2 days to first reply, 21,000+ users) | **[Advertised]** | Not verifiable. Not used as targets. |
| "Best on roles posted in the last 24–48 h" | **[Advertised]** | **[Ours]** Useful heuristic: rank fresh postings higher in discovery. |

### 1.4 What we will deliberately not copy

- LinkedIn automation (connection requests, messaging, reading LinkedIn replies).
- Paid B2B contact databases as a requirement.
- Unattended sending ("randomised schedule") without per-message approval.
- Any proprietary code, private APIs or datasets. Everything here comes from public pages.

---

## 2. Existing repository audit

### 2.1 Overview (verified by reading code)

- Monorepo using npm workspaces.
- `server/`: Express 5, ESM JavaScript, Knex, better-sqlite3, zod 4, pino.
- `client/`: React 19, Vite 8, Tailwind v4, react-router 8.
- Node ≥ 20.12 (Node 22 in this container).
- About 15k lines of source plus 4.3k in the lockfile. 9 Knex migrations, 12 route modules, about 20 services.
- Tests: 17 server test files with about 106 `it/test` cases, plus 6 client unit tests (pure helpers only). Real Gemini, Gmail, GitHub, Tavily, Hunter and Tomba calls are all faked in tests.
- Documentation: `README.md`, `PROJECT_CONTEXT.md` (development log), `docs/PROJECT_GUIDE.md` (704 lines), `docs/SETUP.md`, `docs/GMAIL_SETUP.md`.
- History: commits M1–M9 plus three upgrades (by Claude), then 5 recent manual UI refactors (10 Dec 2026, by the repository owner) touching Sidebar, AppLayout, navigation, DashboardPage and JobsPage.

### 2.2 Module-by-module status

| Area | Implementation (files) | Status | Evidence / caveats |
|---|---|---|---|
| **Security / app shell** | `app.js`, `middleware/localOnly.js` (Host guard, CSRF header guard), helmet, CORS, rate limits, pino redaction | Working (by code) | Binds 127.0.0.1. No authentication, by design: localhost single-user. |
| **Config** | `config/env.js` (zod-validated) | Working | `AI_PROVIDER` enum is only `gemini` or `mock`. |
| **Database** | SQLite via Knex; 9 migrations; `db/enums.js` | Working | Single-user schema: no `user_id` anywhere; `profile` is a single row; `oauth_tokens.provider` is unique. Migration down-paths use raw `DROP COLUMN` on purpose. |
| **Auth / user profiles** | None (localhost single user) | Missing (by design) | Multi-user later needs a `users` table and `user_id` on all owned tables. |
| **Resume parsing** | `services/profile/resumeParser.js` (unpdf, mammoth, magic-byte detection), `profileService` | Working, tested | PDF/DOCX/TXT only; scanned PDFs yield no text (no OCR). Emails and phones are extracted locally and redacted before the AI call. Minor bug: a global-flag regex `EMAIL_RE.test()` is reused in `.filter()`, so `lastIndex` state can make link filtering inconsistent (low impact). |
| **Profile extraction (AI)** | `ai/prompts/resumeExtraction.js`; proposal → review modal → import | Working with Gemini (real API untested) | Requires `ai_data_consent`. No preference fields (notice, compensation, relocation, work authorisation). |
| **Job ingestion** | `services/jobs/extractionPipeline.js`, `integrations/ats/{greenhouse,lever,ashby}.js`, JSON-LD, Cheerio, rules (`sections.js`, `facts.js`), grounded AI (`job-parse-v2`), keyword fallback | Strong, tested | Per-field provenance and confidence. LinkedIn/Naukri/Indeed/Glassdoor/Wellfound/Instahyre are never fetched (`PASTE_REQUIRED`). robots.txt and SSRF guard in `utils/http.js`. |
| **Job discovery (finding new jobs)** | Not present | **Missing** | Only single-job add (URL or paste). No company watchlist, board polling, feed or freshness. |
| **Job ↔ profile matching** | Not present | **Missing** | No match score, gap list or recommendations. |
| **Company / domain resolution** | `companies/domainResolver.js`, `companyService` | Working, tested | Search-based fallback needs a search provider. |
| **Contact discovery** | `services/discovery/*`; sources `job_posting`, `team_page`, `blog`, `github`, `linkedin_search` (search-engine snippets only), `web_search`, `email_search` | Working with caveats, tested with fakes | Without a search API key only `job_posting`, `team_page`, `blog`, `github` and the direct-path part of `email_search` run. Every source stores `verification_status: 'verified_public'`, which really means "found publicly", not verified. Sendability correctly uses `email_status` instead. |
| **Search integration** | `integrations/search/index.js` (Tavily, Serper, Brave, Google CSE) | **Bug** | `search.query(q, { num })` drops the `raw` option before calling the provider, so `emailSearch`'s `{ raw: true }` never enables Tavily `include_raw_content`. Code falls back to fetching pages, so this costs results, not correctness. Tests didn't catch it. |
| **Email finders** | `integrations/emailProviders/{hunter,tomba}.js` | Optional; Tomba unverified against the live API (per `PROJECT_CONTEXT.md`) | Pattern results are labelled `inferred` and blocked from sending. |
| **Ranking** | `contacts/roles.js` (role-level classifier), `contacts/ranking.js` (deterministic score plus reason); optional AI blend 60/40 | Working, tested | HR / executives / sales excluded by default. HAPPPY *does* target HR/recruiters, so consider making this a setting. Recency, location and "alumni of the same school/company" signals are absent. |
| **AI layer** | `ai/index.js` (`generateStructured` with zod validation plus 1 retry; `generateText`), `providers/gemini.js`, `providers/mock.js`; prompts in `ai/prompts/*` with version strings; `ai_requests` log (no prompt content) | Working (Gemini real call unverified) | **No Ollama provider, no provider fallback chain, no JSON-schema-constrained decoding**, provider chosen once and cached. Consent model assumes a cloud provider. |
| **Outreach generation** | `outreachService`, `ai/prompts/outreach.js` (numbered facts P/J/C), `guardrail.js` (deterministic claim checker), versions, claim dismissal, approval | Strong, tested | Guardrail is regex/heuristic, so false positives and negatives are possible. It is also the right foundation for small local models. |
| **Gmail OAuth and send** | `integrations/google.js` (PKCE, refresh, revoke, MIME), `gmailService`, `sendService.sendTrackedEmail` (only send path; idempotency key; daily cap; unknown-outcome handling) | Strong design, tested against a fake Google; **real flow never run** | Scope is `gmail.send` only: no attachments implemented (plain-text MIME), no reply detection. |
| **Approval workflow** | Approve blocked by open claims; send requires `confirm_to` equal to the recipient | Working, tested | Matches the "never send without explicit approval" rule. |
| **Follow-ups** | `followupService`, `followupRepository`, Follow-ups page | Working, tested | **No scheduler.** Due follow-ups are only computed when pages load. Campaign `GET /api/jobs/:id/campaign` → `sync()` *writes* state and schedules follow-ups (a GET with side effects). |
| **Campaigns** | `campaigns/stateMachine.js`, `campaignService.js` (345 lines), `CampaignPage.jsx` (478 lines) | Working, tested (4 cases) | Most complex area and the thinnest test coverage relative to its complexity. |
| **LinkedIn assist** | `LinkedInPanel.jsx`: copy, open profile, "I sent it" | Working | Manual only, compliant. |
| **Application tracking** | `applicationService`, statuses, history, interviews; `ApplicationsPage.jsx` | Working, tested | Route exists but is **no longer in the sidebar** after the 10 Dec refactor. Interview time zones are compared lexically (known issue). |
| **Dashboard / analytics** | Backend `GET /api/dashboard/summary` (tested); `BarList.jsx` | **Regressed in the UI** | The refactored `DashboardPage.jsx` is now a static landing panel and no longer calls `dashboardSummary`. `BarList.jsx` is orphaned. Dashboard, Companies and Applications are no longer in `navigation.js` (routes still exist). Possibly intentional; needs a decision. |
| **Background jobs / scheduling** | None | **Missing** | No in-process scheduler, queue or retry. All long work (discovery, extraction) runs inside the HTTP request. |
| **Settings** | `settingsService` (daily limit, follow-up interval, tone, signature, consent, LinkedIn note limit, max follow-ups) | Working | |
| **Deployment** | `npm start` serves `client/dist` from Express on one port; no Docker; no CI config in the repo | Local only | `.npmrc ignore-scripts=true` on purpose (better-sqlite3 prebuilt binaries). |
| **Tests** | vitest + supertest, in-memory SQLite, HTTP and Google test doubles | Good backend coverage | No React component tests, no end-to-end browser tests, no tests against real services. **Not run during this audit.** |

### 2.3 Duplication and code health

- `verification_status` (identity) and `email_status` (sendability) overlap historically. `SENDABLE_VERIFICATION` in `enums.js` appears unused now. Keep both columns, but document that `verification_status = verified_public` means "publicly sourced".
- `role_category` (coarse enum) and `role_level` (fine-grained) both persist. `role_level` is authoritative.
- Several 250–480-line React pages (`CampaignPage`, `DiscoverContactsPage`, `AddJobPage`, `OutreachComposerPage`) could use splitting, but nothing is broken.
- Docs overlap (`PROJECT_GUIDE.md` vs `PROJECT_CONTEXT.md`), but they are current as of 2 Dec 2026. The 10 Dec UI changes are not reflected.

---

## 3. Feature comparison and gap analysis

| Feature | HAPPPY Agent | Our existing implementation | Gap | Priority |
|---|---|---|---|---|
| Local AI provider (Ollama) | n/a (cloud) | None; Gemini only | Provider abstraction exists but has no Ollama, fallback or schema-constrained JSON | **P0** |
| Real-service verification (Gmail, AI) | Production | Faked in tests only | Run a real OAuth and send-to-self; real model calls | **P0** |
| Background scheduler | Yes (timed follow-ups, queued jobs) | None | Need a persistent local job runner | **P0** (for follow-ups and discovery) |
| Bug: search `raw` option dropped | n/a | Present | One-line fix plus a test | **P0** (small) |
| Dashboard/nav regression | n/a | Analytics API exists, UI disconnected | Decide; re-wire or remove | **P1** |
| Run on any job link | Extension, app, link | URL/paste add, ATS adapters, LinkedIn etc. require paste | Bookmarklet/"send selection" helper (manual, user-initiated) | P2 |
| Job discovery feed | "Jobs for you" | None | Company watchlist plus ATS board polling (Greenhouse/Lever/Ashby list APIs) | **P1** |
| Job–profile match score | Yes | None | Deterministic skill overlap plus local embeddings plus LLM explanation | **P1** |
| Resume tailoring | Yes | None | Grounded tailoring (select/reorder only) plus DOCX/PDF export | P2 |
| Candidate preferences (notice, salary, relocation) | Yes | None | Profile fields plus use in replies | **P1** |
| Employee discovery | Yes (B2B data) | Yes, multi-source, provenance (search API optional) | Free search option (self-hosted SearXNG); freshness metadata | P1 |
| Recruiter / HM discovery | Yes | Yes (role classifier) | HR exclusion toggle in settings | P2 |
| Work-email discovery | Paid B2B, "verified" | Public-only plus optional Hunter/Tomba | Inherent: fewer emails. Accept; make manual entry easy | P2 |
| Contact ranking | Not disclosed | Deterministic plus optional AI blend | Add recency, location, shared-background signals | P2 |
| Personalised messages | Yes | Yes, with fact-check guardrail | Tune prompts for small local models | **P1** (with M1) |
| Resume attached to email | Yes (mock-up) | No | Multipart MIME with the active resume file | **P1** |
| Send from own Gmail | Yes | Yes (`gmail.send`) | Real-world verification | P0 |
| LinkedIn automation | Yes | Manual assist only | **Intentionally not built** | n/a |
| Scheduled follow-ups (days/hours) | Yes | Manual due dates; no send window | Scheduler drafts; optional approved send window | **P1** |
| Reply detection | Yes (reads agent threads) | Manual marking | Opt-in Gmail read scope, poll only known threads | P2 |
| Reply assistant (answer recruiter Qs) | Yes | None | Draft-from-profile with guardrail; manual paste first | P2 |
| Notifications | Mobile push | None | Desktop/browser notifications for due items | P3 |
| Application tracking | Yes | Yes (statuses, history, interviews) | Re-add to nav; referral-link-first warning | P1 (small) |
| No auto-apply | Explicit policy | n/a | Keep; add guidance UI | P3 |
| Daily caps / pacing | Yes | Daily email cap | Per-job contact cap; send windows | P2 |
| Analytics | Stats on site | Backend summary only | Reply-rate per role/source; time-to-reply | P2 |
| Multi-user | Yes (SaaS) | Single-user schema | `users` plus `user_id` migration when needed | P3 |
| Mobile app | Yes | None | Out of scope; responsive web is enough | P3 |

### Reuse rather than rebuild

Reuse all of the following as-is:

- JD extraction pipeline and ATS adapters
- Profile and resume handling
- Contact discovery sources and provenance model
- Role classifier and ranking
- Outreach facts plus guardrail
- `sendTrackedEmail` (idempotency, daily cap, unknown-outcome handling)
- Follow-up and campaign state machine
- Applications tracker
- Settings
- Security middleware
- Test harness

The main new work is additive: an AI provider, a scheduler, job discovery and matching, profile preferences, attachments and reply handling.

---

## 4. Proposed architecture

Keep the current layered monolith (routes → services → repositories → SQLite). It is clean, tested and fits a local-first personal tool. Add three cross-cutting pieces: an **AI gateway**, a **local job runner** and an **integration boundary for optional providers**.

```
 Browser (React SPA, localhost)
        │  REST /api (CSRF header, Host guard)
        ▼
 Express API ── routes ── services ── repositories ── SQLite (WAL, single file, local)
        │                      │
        │                      ├── AI gateway ──► Ollama (local, default)
        │                      │                  └► Gemini free tier (optional fallback, consent-gated)
        │                      │                  └► mock (tests)
        │                      ├── Integrations: ATS board APIs, robots-aware fetch, optional search
        │                      │   (SearXNG self-hosted | Tavily/Brave/Serper free tiers), GitHub, Gmail
        │                      └── Guardrails: claim checker, eligibility, approval gates
        ▼
 Job runner (in-process, same Node process)
   - `tasks` table: type, payload, run_at, status, attempts, last_error, lock
   - polls every N seconds; one task at a time (8 GB RAM, one local model)
   - task types: poll_job_boards, score_jobs, discovery_run, draft_due_followups,
                 check_gmail_replies (opt-in), cleanup
   - NEVER sends email by itself unless a message is approved with a send window (opt-in)
```

### 4.1 Key design decisions

1. **AI gateway (`server/src/ai/`).**
   - Providers: `ollama`, `gemini`, `mock`.
   - The gateway's job is routing. `AI_PROVIDER=ollama` by default, with an optional `AI_FALLBACK=gemini|none`. Pick the model per task: small model for extraction and classification, the same or a slightly larger one for writing.
   - Use Ollama's JSON-schema `format` (structured outputs) for `generateStructured`, converting zod to JSON Schema (zod 4 has `z.toJSONSchema`). Keep zod validation and the retry.
   - Per-request timeouts sized for CPU/GPU offload (60–180 s). Health check (`GET /api/tags`) shown in Settings.
   - Context budgeting: truncate or summarise the JD and profile to fit `num_ctx`, since small models degrade sharply past their context.
   - Consent model: local Ollama needs no data-sharing consent. `ai_data_consent` applies only when a cloud provider would receive data. Fallback never fires silently: the fallback setting itself is the consent.
2. **Determinism first, AI second.** The existing pattern (rules → grounded AI → validation) is ideal for small local models. Extend it, and never let AI output reach storage or sending without validation.
3. **Job discovery without scraping.** Poll public ATS **list** endpoints for a user-curated company watchlist:
   - Greenhouse `boards-api.greenhouse.io/v1/boards/{board}/jobs`
   - Lever `api.lever.co/v0/postings/{company}`
   - Ashby public job-board API
   - optionally SmartRecruiters and Workable public endpoints

   Store `first_seen_at`, rank fresh postings higher, and deduplicate on `job_url_normalized` / ATS id. No LinkedIn, Indeed or Naukri fetching.
4. **Matching.** `match_score` = weighted deterministic overlap (required skills, nice-to-haves, seniority vs years, location/work mode, preferences) plus an optional embedding similarity (`nomic-embed-text` or similar via Ollama) plus an LLM "why / gaps" explanation grounded in the facts. Store the components, not just the total.
5. **Email.**
   - Keep `gmail.send`. Add a multipart attachment of the active resume (opt-in per message).
   - Reply detection is a separate, opt-in OAuth upgrade (`gmail.readonly`, a restricted scope). Fine for a personal app in Testing mode with yourself as test user, but refresh tokens expire after 7 days there. Poll only `gmail_thread_id`s we created.
   - Until then, the user marks replies manually (already supported).
6. **Approval invariants (unchanged).**
   - `sendTrackedEmail` stays the only send path.
   - New optional "approved with send window" lets the runner send an already-approved message inside a user-chosen window. It still requires per-message approval and the recipient confirmation captured at approval time, and it still respects the daily cap.
7. **Multi-user readiness without paying for it now.** Don't add `user_id` yet. When needed, one migration adds `users`, then `user_id INTEGER NOT NULL DEFAULT 1` to owned tables, then auth middleware. Keep new tables "ownable" (no global singletons) so that migration stays mechanical.
8. **SQLite stays.** One user, a few thousand rows, WAL mode, pool size 1. Back up by copying the file (add a "Backup now" endpoint later). Revisit Postgres only for multi-user hosting.

---

## 5. AI recommendations that fit the hardware

### 5.1 Hardware

- Intel i5-12450H (8 cores / 12 threads)
- **8 GB system RAM**
- RTX 3050 Laptop GPU, **4 GB VRAM** (likely; the 6 GB variant exists, so check with `nvidia-smi`)

The binding constraint is 8 GB of RAM shared with Windows, a browser, Node and Vite. Plan for about **3–3.5 GB of VRAM and about 2–3 GB of free RAM** for the model.

### 5.2 What fits

Sizes are approximate, for GGUF Q4_K_M weights.

| Model class | Weights | Fits 4 GB VRAM? | Verdict |
|---|---|---|---|
| 1–1.7 B instruct | about 1–1.3 GB | Yes, with room for context | Fast. Good for classification and simple extraction. Weak writing. |
| **3–4 B instruct** (Qwen 2.5/3 3B–4B, Llama 3.2 3B, Phi-4-mini 3.8B, Gemma 3 4B) | about 2–2.6 GB | **Yes**, with 4–8K context | **Recommended primary.** Good structured JSON; acceptable short emails. |
| 7–8 B instruct (Qwen 2.5 7B, Llama 3.1 8B) | about 4.5–5 GB | No; partial CPU offload | Usable but slow (a few tokens/s) and squeezes 8 GB RAM. Only for occasional "high quality rewrite", not the default. |
| ≥ 12 B | ≥ 7 GB | No | Not realistic on this machine. |

Models change quickly. Pick the best **3–4 B instruct model currently in the Ollama library** that supports structured outputs well, and confirm with a small evaluation set (section 6, M1). The names above are examples known to work at that size, not a fixed choice.

### 5.3 Recommended setup

- **Primary (extraction, classification, ranking explanations, drafts):** one 3–4 B instruct model at **Q4_K_M**. Use Q5_K_M only if VRAM allows with the context you need.
- **Embeddings (job matching, optional):** a small embedding model such as `nomic-embed-text` (about 0.3 GB) or `all-minilm`. Load it only when scoring.
- **Optional quality path:** a 7–8 B Q4_K_M, used manually for "Improve this draft" with a long timeout. Or the Gemini free tier as an explicit, consent-gated fallback. Check Gemini's free-tier limits and data-use terms at the time of use; they change frequently, and free-tier prompts may be used to improve Google products.
- **Ollama settings:**
  - `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`
  - `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0` (reduces KV-cache memory)
  - `num_ctx` 4096 by default (8192 for long JDs), `keep_alive` around 5 m
  - temperature 0–0.2 for extraction, 0.6–0.7 for writing
- **Expectations:** short drafts take a few seconds to tens of seconds; long-JD extraction may take 30–90 s. That is why extraction and discovery should move into the job runner over time.

---

## 6. Milestone roadmap

The sequence is adjusted to this codebase. Much of the suggested M3–M8 already exists, so those milestones become enhancement milestones. Each milestone is independently shippable and keeps all existing tests passing.

### M0: Audit and architecture (this document) ✅
- Deliverable: this file. No code changes.

### M1: Local AI provider (Ollama) and gateway hardening (**recommended first**)
- **Objective:** the app works end-to-end with no paid or cloud AI.
- **Features:**
  - `providers/ollama.js` (REST `/api/chat`, `format` = JSON Schema for structured calls, timeouts, health check)
  - provider selection via env plus per-task model map
  - optional fallback provider (explicit setting)
  - consent semantics (local needs none; cloud requires consent)
  - Settings shows provider, model and health
  - prompt tuning and context budgeting for small models
- **Files:** `server/src/ai/index.js`, new `server/src/ai/providers/ollama.js`, `server/src/config/env.js` (`AI_PROVIDER` adds `ollama`; `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_EMBED_MODEL`, `AI_FALLBACK`), `.env.example`, `settingsService` (consent text), `client/src/pages/SettingsPage.jsx`, `docs/SETUP.md` (new section, not a rewrite).
- **APIs/DB:** `GET /api/system/ai/health`. No migration (`ai_requests.provider` is a free string).
- **Dependencies:** none new (use `fetch`). Ollama installed by the user.
- **Acceptance:**
  - with `AI_PROVIDER=ollama` and a 3–4 B model, these all work end-to-end locally: resume extraction, JD extraction, outreach and follow-up drafts
  - invalid JSON is retried, then surfaced clearly
  - Ollama down → clear 503 with a "start Ollama" hint
  - fallback never used without the setting
- **Tests:** provider unit tests with a fetch double (success, schema-constrained JSON, timeout, connection refused, malformed JSON), gateway fallback tests, consent tests. All existing 106+ tests still pass. Plus a small **offline eval script** (not CI) with about 10 real JDs and 2 resumes, to compare models on field accuracy and guardrail-flag rate.
- **Risks:** small-model JSON quality (mitigated by schema-constrained decoding plus zod plus rules-first); latency; RAM pressure while the browser is open.

### M1.5: Stabilisation (small, can be folded into M1)
- Fix the `search.query` `raw` option bug (plus a test).
- Fix the `resumeParser` global-regex `.test` bug.
- Decide the Dashboard/nav question: re-wire `DashboardPage` to `dashboardSummary` or keep the landing page and add a stats section; restore Applications/Companies/Dashboard nav entries if wanted.
- Rename or document `verification_status` semantics; remove dead `SENDABLE_VERIFICATION`.
- Make the campaign `GET` read-only: move `sync()` writes to an explicit `POST …/campaign/sync` or the runner.
- Run the full test suite and a real Gmail send-to-self; record results in `PROJECT_CONTEXT.md`.
- **Acceptance:** green test run, one real send verified, documentation updated.

### M2: Job discovery and normalisation

> **Status (2026-12-19): Job Feed implemented; automated discovery not yet.** `jobs.feed_status` (new | saved | dismissed; migration `20261219000011_job_feed.js`) on the existing jobs table, `/api/job-feed` (list with search, filters, sort and pagination; add; save, unsave, dismiss, restore and track) and a Job Feed page in the main navigation. Jobs come in only through "Add job" (URL extraction or manual entry). "Date discovered" is `created_at`. Still to build from this plan: the company watchlist (`job_sources`), the Greenhouse, Lever and Ashby list adapters, `posted_at`, and scheduled polling through the M3 runner.
>
> **Status (2026-12-20): automated discovery implemented (delivered as milestone "M4 Automated Job Discovery").** Migration `20261220000012_job_discovery.js` adds `job_sources` (followed boards: platform, board identifier, region, company name, enabled, health), `job_source_runs` (per-source run history) and `job_source_postings` (posting ↔ job link with `posted_at`, first and last seen, content hash and match reasons). The jobs table is unchanged: discovered jobs are ordinary Job Feed jobs with `feed_status` "new". The adapters gained `listJobs` (official public board APIs; fixed API hosts only). `discover_jobs` runs hourly on the M3 runner and checks due sources. Preferences are stored in `user_settings` under `job_discovery`; scheduled discovery is opt-in (off by default), and manual runs work either way. The API is `/api/job-discovery` and the page is `/feed/discovery`. This differs from the plan above: there is no `company_id` on sources, and `posted_at`, first-seen and last-seen are stored per posting rather than on jobs.
- **Objective:** find fresh, relevant jobs without scraping.
- **Features:**
  - company watchlist (name plus ATS board slug)
  - list adapters for Greenhouse, Lever and Ashby (extend `integrations/ats/*` with `listJobs`)
  - optional SmartRecruiters/Workable
  - normalise into existing `jobs` (draft/"discovered" state) with `first_seen_at` and `posted_at`
  - deduplicate; "Inbox" UI to save or dismiss
- **Files:** `integrations/ats/*`, new `services/jobs/discoveryFeed.js`, `repositories/jobRepository.js`, new routes `/api/job-feed`, new client page.
- **DB:** `job_sources` (watchlist: company_id, ats, slug, last_polled_at, enabled); `jobs` adds `discovered_via`, `posted_at`, `first_seen_at`, `feed_status` (new | saved | dismissed). Saved jobs follow the existing application flow.
- **Dependencies:** M3 runner for scheduled polling. Manual "Poll now" works first.
- **Acceptance:** adding a watchlist entry and polling lists that company's open roles; re-polling creates no duplicates; robots/ToS-respecting endpoints only.
- **Tests:** adapter fixtures, dedupe, dismissed jobs stay dismissed.
- **Risks:** board slug discovery (user enters it, or it is resolved from a known job URL); public API changes.

### M3: Local job runner (scheduling foundation)
Moved earlier because follow-ups and discovery depend on it.

> **Status (2026-12-19): foundation implemented.** `tasks` and `task_runs` tables (migration `20261219000010_tasks.js`), an in-process runner in `server/src/tasks/` (atomic claim, lease plus heartbeat, recovery of expired leases, bounded retries with exponential backoff, recurring tasks with one catch-up run), `/api/tasks` and a "Background tasks" card in Settings. The task types so far are `ai_health_check`, `cleanup_oauth_states` and `cleanup_task_history`. `poll_job_sources` and `draft_due_followups` are not built yet: they belong to M2 and M8, and any draft task must keep the existing approval and duplicate rules. The code lives in `server/src/tasks/`, not `server/src/jobs/`, because "jobs" already means job postings here.
- **Objective:** reliable background work with no external service.
- **Features:**
  - `tasks` table plus in-process runner (single concurrency, lease or lock, retries with backoff, catch-up after downtime)
  - tasks: `poll_job_sources`, `draft_due_followups`, `cleanup_oauth_states`
  - UI "Activity" list of task runs
- **Files:** new `server/src/jobs/` (runner, registry), `server/src/index.js` (start/stop runner; disabled in tests), routes `/api/tasks`.
- **DB:** `tasks`, `task_runs`.
- **Acceptance:** tasks survive restart; a failing task retries then parks with an error; nothing sends email.
- **Tests:** runner with fake clock; idempotent task handlers.
- **Risks:** laptop sleep (catch-up on wake); keeping SQLite writes short.

### M4: Candidate intelligence and matching
- **Objective:** understand fit before reaching out.
- **Features:**
  - profile preferences (notice period, expected compensation, relocation, work authorisation, target roles and locations already exist)
  - match score with components and gap list
  - "Why this job" explanation (grounded)
  - optional embeddings via Ollama
- **Files:** `schemas/profile.js`, `profileRepository`, new `services/matching/*`, `JobDetailPage`, feed UI.
- **DB:** `profile` adds preference columns; `job_matches` (job_id, score, components JSON, explanation, model, computed_at).
- **Acceptance:** each saved or discovered job shows a reproducible score; explanation cites only facts.
- **Tests:** deterministic scorer table tests; explanation guardrail.
- **Risks:** over-trusting scores; keep components visible.

> **Status (2026-12-20): job matching and scoring implemented (delivered as milestone "M5 Job Discovery Intelligence"); profile preference columns and embeddings not done.** A deterministic scorer (`services/matching/scorer.js`, data in `vocabulary.js`) scores every feed job 0–100 from title (with related titles and role families), skills, location, work mode, employment type and stated experience. Weights are configurable. Details a posting leaves out get half credit and are listed as gaps; every score shows how much of the posting it is based on, and a match is called strong only when at least 75% is stated. Titles in unrelated role families never earn title credit. Title, location, work mode and employment type are soft signals by default (a mismatch lowers the score; the job is still discovered); each can be marked "required" in the preferences to exclude mismatching postings. "Most relevant" applies a recency adjustment of up to 10 points at read time, returned separately; stored scores never change with time. Migration `20261221000013_job_matching.js` adds `job_matches` (job_id, score, quality, coverage, details JSON, prefs_hash, scored_at), so the `model` column from the plan is not there. It also adds `job_source_postings.link_reason`. Scores are recomputed lazily when a scored job field or the preferences change. Matching preferences extend the discovery preferences in `user_settings` rather than `profile`. Discovery also merges the same posting across Greenhouse, Lever and Ashby boards (`services/jobDiscovery/duplicates.js`) only when the company, title, location and description agree. The feed sorts by "Most relevant" and "Highest match score". `GET /api/job-feed/:id/match` returns the explanation. No AI or external calls.

### M5: Contact discovery improvements
- **Features:**
  - free search option: self-hosted **SearXNG** provider (local Docker or Python), keeping the existing optional providers
  - settings toggle to include HR/recruiting generalists
  - freshness and "last seen" on contacts
  - per-job contact cap
- **Files:** `integrations/search/index.js`, `discoveryService`, `roles.js`, Settings.
- **Acceptance:** discovery works with no paid key when SearXNG is running; existing provenance rules unchanged.
- **Risks:** search-engine rate limits behind SearXNG; LinkedIn snippet use must stay snippet-only.

### M6: Ranking and referral intelligence
- **Features:** extra ranking signals (team match from JD, location, shared employer or school with the profile from public evidence only, recency); "best 3 people to contact" recommendation with reasons; local-model AI blend.
- **Acceptance:** ranking reasons are human-readable and reproducible; no invented relationships.
- **Tests:** ranking fixtures.

### M7: Outreach upgrades
- **Features:**
  - resume attachment (multipart MIME, active resume, size cap)
  - grounded resume-tailoring suggestions (select/reorder only, export later)
  - prompt pack tuned for local models
  - guardrail precision improvements
- **Files:** `integrations/google.js#buildMime`, `sendService`, `outreachService`, prompts.
- **Acceptance:** attached PDF arrives intact in a real send-to-self; guardrail blocks invented skills or numbers.
- **Risks:** attachment increases spam likelihood; keep it opt-in.

### M8: Gmail replies, send windows and follow-up automation
- **Features:**
  - runner drafts due follow-ups and notifies
  - optional "approved + send window" scheduled send (per-message approval kept)
  - opt-in Gmail read scope to detect replies on our threads only
  - reply assistant (paste or detected reply → draft answer from preferences, with guardrail)
- **DB:** `outreach.scheduled_send_at`, `send_window`; `email_messages.reply_detected_at`; `oauth_tokens.scopes` already exists.
- **Acceptance:** nothing is ever sent without an approval record; replies stop follow-ups automatically.
- **Risks:** restricted-scope verification if ever multi-user; 7-day token expiry in Testing mode.

### M9: Application pipeline and dashboard analytics
- **Features:**
  - restore the dashboard metrics UI (re-use `BarList` and the summary API)
  - reply rate by role level and source
  - time-to-first-reply
  - stale-application nudges
  - "wait for the referral link before applying" guidance
  - CSV export
- **Acceptance:** metrics match DB counts in tests.

### M10: Reliability and production readiness
- Features:
  - React Testing Library tests for the composer, send and follow-up flows
  - one Playwright smoke test
  - DB backup/restore endpoint
  - structured error telemetry (local only)
  - CI workflow (GitHub Actions: test plus build)
  - optional Docker Compose (app plus Ollama plus SearXNG)
  - multi-user migration plan
- Acceptance: CI green; restore from backup verified.

### Exact implementation order

M1 (+M1.5) → M3 (runner) → M2 (job feed) → M4 (matching and preferences) → M7 (attachments and prompts) → M8 (replies and windows) → M5 → M6 → M9 → M10.

The ordering puts the free/local foundation and correctness first, then the scheduling foundation, then new value (feed and matching), then outreach quality and automation.

---

## 6a. M6 end-to-end validation and reliability (2026-12-20)

> **Status (2026-12-20): M6 validation done; uncommitted, awaiting review.** M6 added no features. It found and fixed four defects (three from real board data, one from a real-socket test) and one performance problem, and added 17 integration and regression tests. After the owner's review it also made two security changes (see "M6 review changes" below), with 14 more tests. The labels below separate what was actually exercised from what was only mocked.

Evidence labels for this section:

- **[Automated]**: an automated test in the repository that passed in the final run (server 439/439, client 130/130, production build OK).
- **[Manual]**: run by hand during M6 against a real process, browser or recorded live data. It is not repeatable from the repository.
- **[Mocked]**: exercised only against fakes (a fake Google, the mock AI provider, a stand-in HTTP server).
- **[Not validated]**: not exercised at all.

### Real job boards (Greenhouse, Lever, Ashby)

How the live data was obtained:

- **[Manual]** This container's network blocks the board hosts by default. The user approved adding `boards-api.greenhouse.io`, `api.lever.co` and `api.ashbyhq.com` to this session's environment.
- The app's HTTP layer connects directly to pinned, self-resolved IPs and has no upstream-proxy support, so it cannot reach the internet from this container.
- Responses were therefore fetched once per board with curl, sequentially with pauses (12 requests in total), and replayed byte for byte into the app's real adapters, discovery service and task runner on a temporary in-memory database.
- The parsing, normalisation, deduplication, scoring and run bookkeeping were exercised on live data. The socket and DNS layer was not; it stays covered by its existing mocked tests.

Boards checked:

| Platform | Boards (postings) | Result |
| --- | --- | --- |
| Greenhouse | gitlab (228), stripe (741), a nonexistent board | **Passed after a fix.** All titles, companies and locations parsed. Posted dates were stored for all 969 postings. HTML-entity content was decoded with no leftover markup. Work mode and employment type are not in this API, so they were empty; GitLab's "Remote, …" locations still count as remote for scoring. The nonexistent board gives a clear "board … was not found" failure on that source only. |
| Lever | leverdemo (10), palantir (315), a nonexistent board | **Passed.** Work mode was filled for 324/325 postings and employment type for 320/325. Posted dates were stored for all of them. Not-found handling is as for Greenhouse. |
| Ashby | ashby (60), linear (32), a nonexistent board | **Passed.** Work mode and employment type were filled for 92/92 postings, and posted dates were stored for all of them. Not-found handling is as for Greenhouse. |

Behaviours checked on that live data:

- **Board-size limits:** 200 new jobs per source per run; the rest are picked up by later runs (Stripe: 200, 200, 200, 141).
- **Idempotency:** 1,386 jobs for 1,386 postings and no duplicates. Re-runs report everything as unchanged.
- **Board input validation:** non-board hosts (`evil.example.com`), `../..` and an empty Ashby path were rejected with `INVALID_BOARD`.
- **Manual add by URL:** one real job per platform was extracted correctly. Adding it again returned `DUPLICATE_JOB`.

**Bug found with real data, now fixed (high impact):**
- Greenhouse boards hosted on a company's own careers page give `absolute_url = https://stripe.com/jobs/search?gh_jid=<id>`.
- The canonical job URL dropped the whole query string, so 740 of Stripe's 741 jobs were treated as duplicates of the first and linked to that one job.
- The fix, `normalizeJobUrl` (in `utils/normalize.js`), keeps job-identifying parameters (`gh_jid`, `ashby_jid`, `jobId`/`job_id`, `jid`, `jk`) and still drops tracking ones.
- Rows saved earlier under the old key are still matched when they are the same job. No migration was needed.

**Bug found with real data, now fixed:**
- Employment type was read as "internship" whenever the word appeared. GitLab's full-time posting says "A job, internship … counts" and was labelled an internship.
- Detection now requires phrasing that describes the position itself.

Not validated:
- **[Not validated]** Live pagination: these APIs return whole boards in one response, and the largest one seen was 6.2 MB, under the 12 MB cap.
- **[Not validated]** Real upstream timeouts and rate-limit responses. These remain **[Automated, Mocked]**.
- **Limitation:** Greenhouse's careers-page URLs (`stripe.com/jobs/search?gh_jid=…`) cannot be added through "Add job by URL", because the page is not a known board and its board identifier is not in the URL. Discovery handles them, and so does pasting the job text.

### Complete workflow

**[Automated]** `test/endToEnd.test.js` covers the full journey through the real API and runner, with recorded-shape board fixtures:
- manual add by URL, then extraction, review, correction and save;
- duplicate add (409);
- discovery of Greenhouse and Lever sources;
- feed scores and explanations;
- search and filters; save, dismiss and restore;
- re-runs that preserve feed states;
- tracking, after which the job appears in My Jobs, Applications and the Dashboard counts;
- cross-source and manual-versus-discovered duplicates;
- per-source failures (timeout, invalid JSON) that do not stop the other sources.

**[Manual]** A browser check ran on a seeded scratch database at 360, 390, 768 and 1280 px. It covered Dashboard, Job Feed, Add job (feed), Discovery, Settings, My Jobs, Job details, Add job (tracker), Outreach, Profile, Applications and Follow-ups. There was no horizontal overflow, no console errors and no failed API calls, and long titles, company names and URLs wrapped correctly.

### Runner

- **[Automated]** Existing tests cover leases, retries, crash recovery, catch-up, graceful stop and restart survival (31 tests). A new import-graph test proves the task handlers, runner and registry cannot reach any Gmail, outreach, follow-up or campaign module, so no background task can send or draft email.
- **[Manual]** A real server process was run with `TASK_RUNNER=on` on a scratch file database:
  - With scheduled discovery off, the hourly `discover_jobs` task ran and recorded "Scheduled discovery is turned off" with no board run.
  - A manual run executed and recorded its failure: "Could not resolve host", because this container has no DNS.
  - A task queued just before SIGTERM survived shutdown ("Task runner stopped") and ran exactly once after restart.

### AI provider (Ollama)

- **[Automated, Mocked]** 21 existing tests use fake fetch: connection refused, timeout, missing model, invalid JSON with retry, fallback only with consent, and health.
- **[Automated]** New `test/ollamaSocket.test.js` uses a real loopback HTTP socket and a stand-in server, not Ollama, with the provider's native fetch. It covers health and model availability, generation, timeout, non-JSON response, missing model, server error and a stopped server.
- **Bug found and fixed:** with credentials in `OLLAMA_BASE_URL`, fetch's own error text quoted the full URL, so the "can't reach Ollama" message showed the password. It is now stripped.
- **[Not validated]** Live Ollama: **live Ollama testing was not performed**; it is not installed here and was not installed. Ollama is not live-validated. No provider defaults changed, and no external AI was enabled.

### Gmail and outreach

- **[Automated, Mocked]** New `test/gmailOutreachE2E.test.js` uses a fake Google with sending switched off. It runs OAuth with exactly `openid email gmail.send`, the callback and connection status. The refresh token is stored encrypted and never returned. The flow then generates, edits and approves a draft and attempts a send. The send is refused with `EMAIL_SENDING_DISABLED`: no Gmail call was made, no message row was written, and the daily counter is unchanged. The logger was captured during the whole flow, and no token, recipient address or message text appeared in it.
- **[Automated]** An unapproved draft cannot be sent even with sending enabled.
- **[Not validated]** The real Google OAuth flow and a real send. **Live Gmail testing was not performed**: neither was attempted, and no email was sent. Gmail is not live-validated.
- **[Not validated by a test]** The "Google OAuth not configured" error. The check was confirmed by reading `gmailService.js`; it cannot be toggled inside the test process because the config is frozen.

### Security audit (findings by severity)

No critical or high-severity findings. These were reviewed by reading the code and running the existing tests:
- password hashing (scrypt);
- signed, hashed and rotated sessions; login rate limits;
- CSRF header and Origin checks; `__Host-` Secure HttpOnly SameSite cookies when deployed;
- constant-time proxy-secret check; the Cloudflare Pages proxy (fixed origin, `/api` only, header and cookie allowlist, fails closed);
- the allowed-hosts guard; the SSRF guard (resolve-and-pin each hop, private ranges, redirects, size caps);
- parameterised SQL; a generic 500 handler; logger redaction.

| Severity | Finding | Action |
| --- | --- | --- |
| Low | The Ollama "can't reach" error echoed credentials embedded in `OLLAMA_BASE_URL`. | **Fixed.** |
| Low | `EMAIL_SENDING` defaulted to *enabled* when unset outside production. | **Fixed after review:** disabled by default in every environment (see below). |
| Low | The manual discovery endpoints (`/api/job-discovery/run`, `/sources/:id/run`, `/sources/:id/retry`) had only the general limit of 300/min, which was also off in tests. | **Fixed after review:** a dedicated limit (see below). |
| Info | The client bundle is one 634 kB chunk (a build warning). | Not changed. |

### Performance

**[Manual]** Measurements with 2,000 jobs, each with a 2.8 kB description:
- The feed takes 15 ms using 6 queries, and the dashboard takes 9 ms. There are no N+1 patterns, and feed responses are paged at about 35 kB.
- The first feed load after a preference change, when every job is rescored, took **3.8 s**.
- The cause was the scorer recompiling regexes and renormalising the whole description for each of several hundred skill phrases.
- **Fixed:** regexes are now cached and the text is normalised once per job. That load now takes **0.55 s**, with identical scores.
- A discovery pass over 1,386 real postings took 2–13 s in memory, bounded by the 200-new-per-run cap.

### M6 review changes (2026-12-20)

**1. `EMAIL_SENDING` is disabled by default in every environment.**
- Real email can leave the app only with an explicit `EMAIL_SENDING=enabled`. Unset, blank or `disabled` all mean off, in development, test and production. An invalid value stops the server at startup.
- The rule is `emailSendingEnabledFrom` in `config/env.js`.
- Unchanged:
  - draft generation, editing and approval;
  - recipient confirmation, which is still checked first (`CONFIRMATION_MISMATCH`);
  - the daily limit, idempotency and unknown-outcome handling;
  - the Gmail OAuth scopes.
- The test suite opts in explicitly (`EMAIL_SENDING: 'enabled'` in `server/vitest.config.js`) so the send-path tests can reach the fake Gmail.
- `.env.example`, `docs/DEPLOYMENT.md` and `docs/GMAIL_SETUP.md` describe the new default.
- **[Automated]** `test/emailSendingDefault.test.js` starts separate Node processes that load the real configuration with `NODE_ENV` set to development, test and production (the latter with the sign-in and proxy credentials it needs). With `EMAIL_SENDING` absent, blank or `disabled`, sending is off; it is on only with `enabled`. The same file checks, with a fake Google, that with sending off a draft can still be generated, edited and approved; that a wrong recipient is refused with `CONFIRMATION_MISMATCH`; and that the real send is refused with `EMAIL_SENDING_DISABLED`, with no Gmail call, no message row and no change to the daily count.

**2. Rate limit on manual discovery runs.**
- `POST /api/job-discovery/run`, `/sources/:id/run` and `/sources/:id/retry` share a limit of 15 requests per minute and 120 per hour. Beyond that they get `429 RATE_LIMITED` with `Retry-After`. The Discovery page shows the server's message.
- It is active in every environment, unlike the general `/api` limits.
- It sits after the CSRF check and sign-in, so rejected and unauthenticated requests do not use up the budget. Its limits can be set through `createApp({ discoveryRunLimit })`.
- Unchanged: deduplication of identical runs; scheduled discovery, which the runner queues directly and never goes through HTTP; reading status, managing sources and preferences.
- **[Automated]** `test/discoveryRateLimit.test.js` covers:
  - the default limits allow 15 legitimate manual runs, then refuse;
  - run, per-source run and retry share one budget, and other endpoints are unaffected;
  - the hourly cap;
  - CSRF-rejected and signed-out requests do not count;
  - a queued manual run still executes, and scheduled discovery still runs through the runner.

### Deployment readiness

- Ready for continued personal use on the existing deployment model: localhost or Cloudflare with password authentication, after review of the changes above.
- Before relying on real email: Gmail was **not** live-tested. Run the real Gmail OAuth flow once with sending still off (the default), then set `EMAIL_SENDING=enabled` and send one email to an address you own.
- Before relying on Ollama: Ollama was **not** live-tested. Check it with Settings → AI health.
- Discovery against real boards needs normal internet access from the machine running the server. It was validated here on recorded live data, not over this container's network.

## 6b. M7 People Discovery & Contact Intelligence

> Numbering: the roadmap in section 6 predates M4–M6 as built. As delivered, M7 is "People Discovery & Contact Intelligence" (approved 2026-12-22), in sub-milestones M7.1–M7.7. The roadmap's original M7 ("Outreach upgrades") moves later.

### M7 decision log (approved)

| # | Decision |
|---|---|
| D1 | HR generalists and executives excluded by default; recruiters included. |
| D2 | Tavily is the default search provider, with a hard monthly cap of 900 credits and no paid fallback (M7.3). |
| D3 | SearXNG stays optional; not a dependency of M7. |
| D4 | Google Custom Search removed entirely in M7.1 (no compatibility implementation). |
| D5 | Hunter and Tomba disabled by default; separate explicit consent per provider; used only through deliberate per-contact actions, never during discovery (M7.3). |
| D6 | AI contact ranking off by default; deterministic scoring preferred; no personal contact information is sent to an AI provider without separate explicit consent. |
| D7 | A deliverability check never promotes an email to Verified or makes it sendable; your confirmation is still required. |
| D8 | At most 25 discovery-linked contacts per job in total (not per run) (M7.2). |
| D9 | Rejected status is preserved so rejected people don't keep reappearing; rejected contacts can be deleted. |
| D10 | The job's location and team location are the default search context; remote and international jobs stay flexible (M7.4). |
| — | Weak identity is below 40. Weak-identity, possibly-former and former people are excluded from bulk approve and bulk shortlist; individual actions need an explicit acknowledgement, which is audit-logged (enforced on the server in M7.5; UI in M7.6). |
| — | Six separate additive migrations (014 in M7.1; the rest in later sub-milestones). |
| — | Safeguards: user-confirmed observations are never silently overwritten by automation; repeats from the same source are not independent evidence; backfilled observations are shown as historical; "Delete and forget" keeps only hashed suppression keys; Gmail sending safeguards and the sendable-email statuses are unchanged. |

### M7.1 Evidence model and trust correction (implemented 2026-12-22)

**Migration `20261222000014_contact_evidence` (additive only).**
- `contact_sources.origin`: `company_controlled`, `self_published`, `third_party`, `search_snippet`, `data_provider`, `user`, `inferred` or `legacy`.
- `contact_observations`: one row per value of one field (`full_name`, `designation`, `department`, `company`, `location`, `email`, `linkedin_url`, `github_username`) seen in one source, with origin, trust (`user_confirmed`, `verified`, `public`, `inferred`), an exact `email_status` for emails, state (`active`, `superseded`, `user_rejected`), `backfilled`, first/last observed dates and a repeat count. Unique per contact, field, value and source.
- `contact_suppressions`: HMAC-SHA256 hashes of identity keys (LinkedIn, email, GitHub, name) per company. No readable values.
- `contacts`: `identity_confidence`, `identity_reasons`, `employment_status` (default `unknown`), `employment_confidence`, `employment_checked_at`, `email_deliverability` (default `unknown`), `email_deliverability_checked_at`, `email_deliverability_provider`. Empty until M7.3/M7.5.
- `job_contacts.relevance_components`. Empty until M7.5.

**Backfill.** Each existing contact gets one observation per non-empty field, marked `backfilled` and shown as historical evidence. It is attached to the earliest source listing that field. Its trust is capped at Public, because a pre-M7 merge could have kept a value from any source, except:
- values from a manual source are User-confirmed;
- the email copies its stored `email_status` exactly;
- the app's own "hiring inbox" labels are Inferred.

No existing column value in `contacts`, `contact_sources` or `job_contacts` is rewritten. A test seeds every email status × review status on the pre-M7 schema and proves that values and email sendability are identical after the migration and after re-resolving every contact. The migration is reversible.

**Trust rules** (`services/contacts/trust.js`):
- Verified needs a company-controlled origin: the job posting, or a page whose host is on the company's domain. A redirect off-domain loses the claim. An email also has to be on the company's domain.
- Search snippets, third-party pages, self-published profiles (GitHub) and data providers (Hunter/Tomba) are at most Public.
- App-made labels and pattern guesses are Inferred.
- A source's own claim can only lower an email's status.

**Resolution** (`services/contacts/evidence.js`). The `contacts` columns are a cache of resolved values, so campaigns, outreach and Gmail read them unchanged. For each field:
1. Your rejected values are never shown again from automation.
2. Your latest own value wins.
3. A backfilled value stays as shown; disagreeing newer evidence becomes a visible conflict.
4. Otherwise: higher trust, then more independent sources, then the most recent. Independent means a distinct source type and website host; repeats and other pages of the same site count once.

Identity keys (email, LinkedIn, GitHub) are stricter, as before M7: automation only fills an empty key or raises the status of the same address. A different address is kept as a conflicting alternative.

**Discovery sources.** No source sets `verification_status: 'verified_public'` any more; trust is derived centrally. The legacy column is kept but is now written from the name's trust for new contacts: verified → `verified_public`, public → `none`, inferred → `inferred`.

**Behaviour changes:**
- an email seen only in a search snippet (even with a company URL) is Public;
- Hunter/Tomba "public + valid" results are Public (`public_unverified`), not sendable until you confirm;
- email search attributes an address from full page text before snippets;
- a GitHub profile email stays Public, as before.

**D6.** `ai_rank` defaults to false. A new setting, `ai_contact_consent` (off by default; changes are written to `audit_log`), gates both AI ranking and AI name extraction from page text, for local and cloud providers alike. Without it, names come only from structured page data (JSON-LD, article metadata, GitHub, search titles) and the job's extracted hiring contacts.

**D4.** The Google CSE provider, its keys and its documentation were removed. An old `SEARCH_PROVIDER=google_cse` is read as `none` with a startup warning, so the server still starts.

**D9 / "Delete and forget".**
- `DELETE /api/contacts/:id?forget=true` deletes the contact, its sources, observations and job links (as plain delete always did) and stores only keyed hashes of every identity key recorded for the person.
- Discovery skips suppressed people and says so in the run notes.
- **Lifting a suppression needs an explicit manual action.** The only way is adding the person yourself (`POST /api/contacts`). Background discovery, automatic merging and email lookups only check suppressions and never lift one.
- Every lift is written to `audit_log` (`action: suppression_lifted`, the new contact's id, the reason and the number of keys lifted). It holds no names, emails or hashes.
- Plain `DELETE` is unchanged.
- The HMAC key is random, generated locally and stored in `user_settings`. It is never returned by the settings API.

**API:** `GET /api/contacts/:id` gains `fields`: per field, the shown value, trust, user-confirmed and historical flags, conflict, evidence sources (origin, URL, snippet, first and last observed, repeat count) and alternatives. `GET /api/discovery/sources` gains `ai.contact_consent`.

**Unchanged:** the `SENDABLE_EMAIL_STATUSES` set, `emailEligibility`, review approval, Gmail OAuth scopes, `EMAIL_SENDING` (disabled by default) and every outreach safeguard.

**Left for later sub-milestones:** background runs and the 25-contact total cap (M7.2), Tavily budget and per-provider consent for Hunter/Tomba (M7.3; `email_lookup` is still an explicit, off-by-default option of a discovery run until then), targeting (M7.4), identity, employment and relevance scoring (M7.5), and the field-level UI, hiding rejected people in job lists, and a Delete-and-forget button (M7.6).

### M7.2 Background discovery runs (implemented 2026-12-22)

**Migration `20261222000015_people_runs`** (additive, reversible):
- `people_search_runs`: job (cascade), `task_id` (the M3 task, `SET NULL`; its attempts are in `task_runs`), trigger (`background` | `interactive`), status (`queued` | `running` | `succeeded` | `failed` | `cancelled`), options, per-source progress, attempt, counts (created, linked, skipped rejected / suppressed / over the cap), `cap_reached`, error, `cancel_requested_at` and timestamps.
- A partial unique index allows **one active (queued or running) run per job**.
- `job_contacts.link_source` (`discovery` | `manual`). Existing links are backfilled as `manual` when the contact's only sources are manual, otherwise `discovery`, which is the conservative choice for the cap.

**Task `discover_people`** (`src/tasks/handlers/peopleDiscovery.js`):
- Manual only: no `recurring`, and `manual: false`, so `POST /api/tasks` cannot queue it. Only `POST /api/jobs/:id/people/runs` does.
- Runs in the existing single-worker runner with its lease, heartbeat, timeout (20 min) and bounded retries (2 attempts). `retryOnInterrupt` is safe because people merge into the same contacts and the cap is counted from the database.
- Never calls an AI, Hunter or Tomba, and never sends anything.
  - AI name reading was moved to `discovery/aiPeople.js`. It reaches a source only as `options.extractPeople`, which only the interactive endpoint passes.
  - Without it, the job posting, team page and blog sources use the deterministic paths (named hiring contacts, JSON-LD, bylines). The web-search source, which needs AI to read names, is skipped with a note.
- An import-graph test proves the handler cannot reach Gmail, outreach, campaigns, follow-ups, `ai/`, the email-finder providers, `aiPeople.js`, `discoveryService.js` or any route. The existing all-handlers test covers it too.

**Shared core** (`discovery/runCore.js`), used by both the task and `POST /api/jobs/:id/discover`:
- **Cap:** at most **25 discovery-linked contacts per job in total**, across all runs.
  - Contacts you link or add yourself don't count.
  - Over the cap, a new person is not created at all, and an existing company contact is not linked. Both are counted and noted.
  - Unlinking a discovered contact frees one place.
- **Rejected people** are skipped: they are not updated, get no new evidence and are not linked to other jobs. They stay rejected, and stay linked where they were (D9).
- **"Delete and forget" people** are skipped. Nothing in a run lifts a suppression.
- New links are made right after each source, so progress, the cap and a cancelled or interrupted run stay exact.

**Lifecycle and recovery:**
- **Starting:** a run is created as `queued` with its task. While it is queued or running, another start for the same job returns `409 PEOPLE_RUN_ACTIVE`, and so does `POST /discover`.
- **Cancelling:**
  - A queued run is cancelled at once, with its task.
  - A running run stops before its next source and ends `cancelled`, keeping what was saved.
  - Interactive runs can't be cancelled.
- **Crash recovery:** an expired lease requeues the task (attempts remain) or fails it. A run whose task has ended without closing it is marked `failed` the next time it is read or a run is started, so it never blocks the job. An interactive run with no progress for 15 minutes is closed the same way.

**API** (behind sign-in and the CSRF checks like every `/api` route):
- `POST /api/jobs/:id/people/runs` → `202 { run, runner_running }`. Body: `{ sources, include_excluded }`, strict: `email_lookup` and `ai_rank` are refused.
- `GET /api/jobs/:id/people/runs` → `{ items, cap: { limit, discovery_links } }`.
- `GET /api/people-runs/:id`.
- `POST /api/people-runs/:id/cancel`.
- Starting runs counts against the existing manual-discovery run limit (15 a minute, 120 an hour, shared with job-discovery runs). Reading progress is not limited by it.

**Compatibility:** `POST /api/jobs/:id/discover` is unchanged for callers. It still runs in the request, and still offers AI name reading and ranking (with consent). (Its `email_lookup` option was removed in M7.3; see below.)
- It is now recorded as an `interactive` run and obeys the cap and the skip rules.
- Its response adds `cap` and `run_id`.
- The client still uses this endpoint. A background-run UI belongs to M7.6.

### M7.3 Providers, budgets and consent (implemented 2026-12-22)

**Migration `20261222000016_provider_usage`** (additive, reversible):
- `provider_usage`: one row per provider and **UTC calendar month** (`YYYY-MM`, unique): `used`, `reserved`, `calls`, `refunded_calls`, `blocked_calls`.
- `provider_reservations`: one row per metered call (provider, month, amount, charged, status `open` | `settled` | `refunded` | `expired`, purpose). It holds no query, name or email.

**Accounting** (`services/providers/providerUsage.js`):
- **Reserve, then settle.** Before every metered call, the maximum cost is reserved with one conditional `UPDATE … WHERE used + reserved + amount <= budget`. SQLite serialises writes, so concurrent discovery runs or clicks can never exceed the budget together. A refused reservation increments `blocked_calls` and no request is sent.
- After the call, the reservation is settled at the actual charge: Tavily's reported credits (1 for a basic search), Hunter 1 for a found email and 0 for "not found", 0.5 for a verification and 0 for "unknown"; Tomba 1 for a found email or a verification, 0 for "not found" or "unknown".
- **Failures:** refunded when the provider certainly did not charge (an HTTP error status including 429, a refused connection, a refused URL). A timeout or an unreadable answer is charged in full, because the provider may have counted it. A reservation left open by a crash is settled at its full amount after 15 minutes. So usage can be over-counted, never under-counted.
- **No retries** for metered calls (`retries: 0`), so one query is one charge.
- **Month boundary:** months are UTC calendar months, whatever the server's time zone. A call reserved before midnight is settled in the month it was reserved.
- **Budgets:** defaults Tavily 900 (of 1,000 free), Hunter 50, Tomba 25; Serper and Brave are tracked with no limit. Stored in `user_settings.provider_budgets`; Tavily always has one. Changes are audit-logged (`provider_budget_changed`, old and new value).

**Search (Tavily):**
- `search.query()` meters Tavily (and counts Serper/Brave). When the budget is used up, the sources stop searching and note "Search skipped: The monthly Tavily budget is used up…"; the job posting, team page, blog and GitHub sources still run. There is no fallback to another provider.
- Background `discover_people` runs may use the budgeted Tavily search (as in M7.2); they can never reach Hunter, Tomba or AI. The import-graph test now also forbids `contactEmailService.js`.

**Hunter and Tomba (D5):**
- Each needs its key in `server/.env` and its own consent (`hunter_consent`, `tomba_consent`, off by default), checked on every request with nothing cached, so revoking stops the next call. Consent changes are audit-logged (`consent_changed`, from/to).
- The automatic email-finder chain is gone (`findEmailWithProviders`, `email_lookup` in discovery). `email_lookup: true` on `POST /discover` is accepted for old clients and returns an "unavailable" note pointing to "Find email".
- **Per contact only**, after you confirm:
  - `GET /api/contacts/:id/find-email?provider=` previews exactly what would be sent (`first_name`, `last_name`, `domain`), the cost, usage and availability. No call, no charge.
  - `POST /api/contacts/:id/find-email` `{ provider, confirm: true }` sends only those three values. A found email is recorded as `data_provider` evidence: Public at most (Inferred for a pattern guess), never Verified or User-confirmed, and resolved by the M7.1 rules, so it never replaces a user-confirmed or stronger email (it becomes an alternative). An email of a "Delete and forget" person is not stored.
  - `GET` / `POST /api/contacts/:id/check-deliverability` sends only the email address and updates only `email_deliverability`, `_checked_at` and `_provider`, and only if the email is still the one that was checked (`409 EMAIL_CHANGED` otherwise). It never changes `email_status`, identity, employment or relevance, and never makes an email sendable (D7). Changing the email resets the result to `unknown`.
- Refusals: no key `403 PROVIDER_NOT_CONFIGURED`, no consent `403 PROVIDER_CONSENT_REQUIRED`, budget `409 PROVIDER_BUDGET_EXHAUSTED`, missing name or domain `422 CONTACT_DETAILS_MISSING`, no `confirm: true` `400`. Provider failure `502 PROVIDER_FAILED` without echoing the provider's message.
- The POST actions sit behind sign-in, CSRF and a new limit of 10 a minute and 60 an hour (`PROVIDER_ACTION_LIMIT`).
- Audit: `provider_find_email` / `provider_check_deliverability` with provider, outcome and credits only: no names, domains or emails.

**Visibility:** `GET /api/discovery/sources` adds `providers[]`: key configured (a boolean, never the key), consent, selected, monthly usage (budget, used, reserved, remaining, reset date), available, `blocked_reason` (`no_key` | `no_consent` | `budget_exhausted` | `not_selected`) with an explanation, and per-action availability for Hunter and Tomba. `search` adds `usage`, `available` and `message`. The UI shows this in **Settings → Paid providers** (consent switches, budgets, usage bars) and as **Find email** / **Check deliverability** on a contact (shown only when a provider has its key and consent), each with a confirmation of what will be sent.

**Testing:** all provider tests use fakes (`server/test/m7Providers.test.js`, plus `discovery2.test.js`). **No live Tavily, Hunter or Tomba call has been made**; the response mappings follow the providers' public documentation and need live validation with your own keys if you choose to do that.

### M7.4 Company and team targeting (implemented 2026-12-22)

**Migration `20261222000017_job_people_targets`** (additive, reversible):
- `job_people_targets`: **one row per job** (unique `job_id`, deleted with the job). It has two halves that are never mixed:
  - **suggestions** (`suggested_teams`, `suggested_departments`, `suggested_roles`, `suggested_locations`, `suggested_location_mode` and its reason, `suggested_work_mode`, `suggested_seniority`, `suggestion_notes`), with `suggestions_hash` and `suggestions_version`;
  - **your edits** (`teams`, `departments`, `roles`, `locations`, `location_mode`, `include_recruiters`, `include_hr_generalists`, `include_executives`). `NULL` means "not edited".
  - `location_mode` and `suggested_location_mode` are restricted to `filter` | `signal` | `any` by CHECK constraints.
- `people_search_runs.targeting_snapshot`: the effective targeting a run uses, copied when the run is created.

**Precedence:** effective value = your edit ?? the suggestion ?? the default. Include toggles default to recruiters **in**, HR generalists and executives **out** (D1); sales/marketing stay out. Suggestions are recomputed automatically when the job's title, description, location, work mode, department, seniority, category or company name changes (or the extractor changes). A refresh writes only the suggestion columns, so **your edits always survive it**. Setting an edited field back to `null` returns it to the suggestion.

**Deterministic extraction** (`services/discovery/targeting/extract.js`; no AI, no network):
- **Teams:** "join our X team", "in/on/for/as part of the X team/squad/group/pod/tribe", "The X team is hiring / owns / builds", and "Team: X" lines. Words like *our, talented, fast-growing* are stripped, and so is the company name ("Acme Payments" → "Payments"). The company itself ("join the Acme team"), generic phrases ("our amazing team") and collaboration ("work with the Marketing team") are not teams.
- **Departments:** "X org / organization / department / division", "Department: X" lines, a function word used as a team ("our engineering team" → Engineering), and the structured `department` field. Only when none is stated, one is **inferred** from the job title or category (for example "Engineering"), marked `explicit: false`.
- **Locations:** the structured location field, split on `;`, `|`, ` / `, " or ", " & ". From the description: "the team is based in X", "X-based team", "our X office/hub", "this role is based in X", and "Remote (US/EMEA/…)". The same city stated twice is one place.
- **Work mode:** the structured field, else "Remote"/"Hybrid" in the location, else phrases in the description. When phrases conflict, the most flexible is kept and the conflict is noted.
- **Seniority:** the structured field, else title words.
- **Roles to look for:** "reports to the X" is explicit. Otherwise defaults by level and area are inferred (Engineering Manager, Tech Lead, the senior peer role; Engineering Director for manager/director jobs; the peer role for entry/mid jobs).
- **Evidence:** every suggestion carries `{ text, source, explicit }`. `text` is the exact sentence of the description (cut to 300 characters around the match) or the structured field's value. `source` is one of `job_description`, `job_title`, `job_location`, `job_department`, `job_workplace_type`, `job_seniority`, `job_category` or `default`.
- **Notes** explain what was missing or ambiguous: no team, several teams, no location, conflicting work modes, the inferred department.
- **Limitations:** English phrasing only. A team is found only next to a team word or on a "Team:" line. Places must be capitalised and in a recognised phrase. Unusual phrasing is missed, not guessed. Several mentioned teams are all suggested (up to 5), with a note to pick one. Suggestions are a starting point to check and edit.

**Location modes (D10):**
| Mode | Suggested when | Queries | Who is kept |
|---|---|---|---|
| `filter` | One place (or one city twice) and not remote | Every people query is scoped to the target places (`"A"` or `("A" OR "B")`) | People whose stated location matches none of the target places (aliases like Bangalore/Bengaluru understood) are skipped and counted. People with **no stated location are kept** |
| `signal` | Remote, any "Remote (…)" target, several countries, or more than two places | Unscoped queries, plus up to two place-scoped queries for the top role | Everyone: location never excludes. Its ranking use is part of the M7.5 relevance components |
| `any` | No location stated | No place terms | Everyone |

Remote targets are never used as query terms or filters. You can edit, add or remove locations and change the mode.

**Query generation** (`targeting/queries.js`), in priority order (queries run until `SEARCH_MAX_QUERIES` or the M7.3 budget stops them):
1. Top target roles within the team(s), or within a specific department when no team is known (never plain "Engineering").
2. A technical recruiter, when recruiters are included.
3. Signal mode: the top role near each target place.
4. Each target role at the company.
5. "CTO" / "HR Business Partner" only when you include executives / HR generalists.
6. The original M7.3 role list fills any remaining allowance, so recall never drops below before. In filter mode these are place-scoped too.

Duplicates are removed (case and spacing ignored). Email search adds one company-wide `"@domain" "Company" "Team"` query, and never place terms. The web-search source (interactive only) adds one team talk/blog query. Values in queries are validated plain text, so no quotes or operators can be injected.

**Runs:** `POST /api/jobs/:id/people/runs` and the interactive `POST /api/jobs/:id/discover` both snapshot the effective targeting into the run. The background task uses the run's snapshot, so **editing targeting affects later runs only**. A run without a snapshot (created before M7.4) uses the original queries and rules. The cap of 25, rejected and suppressed handling, the Tavily budget meter, and the rule that background runs never call Hunter, Tomba or AI are unchanged. Tests cover each of these.

**API** (behind sign-in; PUT also needs the CSRF header):
- `GET /api/jobs/:id/people/targeting` → `{ job_id, suggested: { teams, departments, roles, locations (each { name, explicit, source, evidence, kind? }), location_mode, location_mode_reason, work_mode, seniority, notes, version, suggested_at }, edits: { teams, departments, roles, locations, location_mode, include: { recruiters, hr_generalists, executives }, updated_at }, effective: { teams, departments, roles, locations: [{ name, kind }], location_mode, include, work_mode, seniority }, origin: { teams: 'suggested'|'edited', …, include_recruiters: 'default'|'edited', … } }`. It creates or refreshes the suggestions (derived data) when needed.
- `PUT /api/jobs/:id/people/targeting`: strict body, every field optional, at least one required.
  - Fields: `teams` (≤10), `departments` (≤5), `roles` (≤10), `locations` (≤10) as string lists or `null`; `location_mode` (`filter`|`signal`|`any`|`null`); `include: { recruiters, hr_generalists, executives }` (boolean or `null`).
  - Each value is 1–80 characters of letters, numbers, spaces and `. , & / + # ' ( ) -`. Line breaks, quotes and unknown fields are refused (400). Case-insensitive duplicates are dropped.
  - Unknown job: 404. Only the fields sent change, and only that job's row.
  - Rate limited: `TARGETING_EDIT_LIMIT`, 30 a minute and 300 an hour, in every environment.

**No UI yet:** targeting is available through the API. Editing it in the app belongs with the people panel (M7.6).

### M7.5 Relevance and confidence v2 (implemented 2026-12-22)

Four measures, computed by deterministic rules (no AI), stored separately and never fed into each other:

| Measure | Question | Stored in | Never uses |
|---|---|---|---|
| **Identity confidence** 0–100 | Is this a real person, matched correctly? | `contacts.identity_confidence`, `identity_reasons` | relevance, employment, email trust, deliverability |
| **Current employment** | Do they work at the company now? | `contacts.employment_status`, `employment_confidence`, `employment_reasons`, `employment_checked_at` | relevance, identity, email |
| **Email trust** | Where does the address come from? | M7.1, unchanged: `email_status` and the email observations | deliverability, relevance, identity |
| **Job relevance** 0–100 | How useful is this person for this job? | `job_contacts.relevance_score`, `relevance_components` (per job) | identity, employment, email trust, deliverability |

**Migration `20261222000018_contact_scoring`** (additive, reversible):
- `contacts.employment_reasons`, plus your own mark: `employment_user_status` and `employment_user_marked_at`. There is a cache stamp for the identity and employment scores: `scores_version` and `scores_computed_at`.
- `contact_sources.match_basis`: `strong`, `name`, `new` or `manual`.
- `job_contacts` gains:
  - the relevance cache stamp: `relevance_version`, `relevance_inputs_hash`, `relevance_computed_at`;
  - the opt-in AI result: `ai_relevance`, `ai_relevance_reason`;
  - the per-job shortlist: `selection` (`shortlisted` | `skipped` | NULL) and `selection_updated_at`.
- `relevance_score` is **0–100** from M7.5 (it was 0–1). Older rows have no `relevance_version` and are recomputed on the next read; no stored value is rewritten by the migration.

#### Identity confidence (`services/contacts/scoring/identity.js`)

| Part | Points |
|---|---|
| Base: the strongest origin that showed the name | company page or job posting 45 · own profile (self-published) 35 · search snippet 30 · third-party page 25 · email-finder provider 20 · historical (pre-M7) 20 · app label 0 |
| The name and the company appear together in one source (a company page counts) | +15, once |
| Each further **independent** source showing the name (distinct source type + website) | +10, at most +20. Repeats, other pages of the same site, and sources attached by name only never count |
| Strong identifiers | LinkedIn +15 · email: user-confirmed or verified +10, public +5, inferred 0 · GitHub +5. At most +25 |
| Only one name word | −20 |
| Another source gives a different name, at least as trusted | −15 |
| Two different LinkedIn profiles, or two different GitHub users | −20 each |
| Same-name contacts at the company | −10, or −5 when this contact has a strong identifier |
| You added the person or typed their name | at least 90 |

- **Levels:** weak below 40, moderate 40–69, strong 70 and above.
- A team inbox has no identity score (`not_applicable`) and is not gated by identity.
- Every point is listed in `identity_reasons` as `{ text, points }`.

#### Current employment (`scoring/employment.js`)

- **`former`:** a source says "former", "ex-", "previously at", "used to work", "left" or "alumni" about the company (or the title says "Former …"), and nothing newer places them there.
  - Confidence: 80.
  - If an older source placed them at the company: 65.
- **`possibly_former`:** a source **newer** than the last sighting at the company names another employer ("now at", "currently at", "joined", "moved to"). Confidence: 65.
- **`current`:**
  - A company page or the job posting seen within 180 days: 85. Within 365 days: 70.
  - Otherwise a search snippet or other public source seen within 180 days: 55.
  - Each further independent source adds 5, up to 95 with a recent company page and 60 without one.
  - Older contrary evidence caps confidence at 45. A snippet alone is never above 60.
- **`unknown`:**
  - no source places them at the company;
  - only historical (pre-M7) evidence does;
  - or the last non-company sighting is more than 180 days old ("too old to show current employment").
- **Recency** is the date the app last observed each source, because a search snippet's own date is unknown.
- **Your mark** (`POST /api/contacts/:id/employment`, `current` | `former` | `null`) always wins, with confidence 100.
  - Newer automated evidence is listed beside it ("Newer evidence suggests …; your mark is kept") and never applied over it.
  - Each mark is written to `audit_log` as `employment_marked`, with from and to.

#### Email trust

- Unchanged: the M7.1 resolver and labels (user-confirmed, verified, public, inferred) and the sendable set.
- Contact responses add `email_trust: { trust, email_status, sendable, block_reason, deliverability: { status, checked_at, provider, affects_trust: false } }`.
- Identity confidence and relevance never promote an email. Tests cover a strongly identified person with a public email (still not sendable) and a "deliverable" result (trust unchanged).

#### Job relevance (`scoring/relevance.js`), weights adding up to 100

| Component | Max | Points |
|---|---|---|
| Role | 40 | Title contains a target role 40 · same kind of role as a target 34 · otherwise by role: hiring manager 38, EM or tech lead 32, director 26, senior engineer 24, SDE II 20, engineer 18, SDE I 14, **technical recruiter 30** vs recruiter 18, talent acquisition 22 / 14, unclear 4 · a role the job's targeting leaves out (executives, HR, recruiters off; sales always) 0 · not stated 8 |
| Team | 20 | A target team in their title or department 20 · a source mentions them with it 14 · a specific target department 10 · the job's broad function only 6 · not stated 6 (neutral) · **a different stated team or department −5** |
| Location | 15 | In a target place 15 · not stated 5 · not used for this job (mode `any`, or remote targets only) 8 · elsewhere: 2 in `signal` mode, **−5 in `filter` mode** |
| Seniority | 15 | How their level fits the job's level. Senior job: lead 15, director 12, senior 12, peer 8, junior 4. Manager job: director/lead 15, senior 8, peer 5, junior 3. Mid-level job: senior and peer 15, lead 13, junior 10, director 8. Entry job: peer and junior 15, lead and senior 12, director 6. Unknown on either side: 8 (neutral) |
| Skills | 10 | Distinct required skills named in their title, department, notes or sources: 4 each, at most 10. Each skill counts once, however often it repeats. Generic words (communication, agile, testing, …) never count |

- Missing information gets a neutral share, never zero for "unknown". Only explicit contradictions subtract.
- Rejected people score 0.
- **AI (D6):** only with your consent and the interactive "AI ranking" option. The final score is 60% the rule score + 40% the AI's, shown as its own `ai` component, and kept when the score is recalculated. Background runs never call an AI.
- `relevance_reason` remains, as the matching and contradicting component details joined.

#### Ranking and gating (`scoring/gating.js`, `scoring/approvalGate.js`)

- **Order for a job** (`GET /api/jobs/:id/contacts` returns `rank`; people you rejected always come last):
  1. solid identity before weak (below 40);
  2. then current, unknown, possibly former, former;
  3. then relevance;
  4. then name.
  - A highly relevant weak identity never ranks above a solid one. The ranking is per job.
- **Gated people:** weak identity, `possibly_former` or `former`.
  - **Bulk** approve (`POST /api/jobs/:id/contacts/review`) and bulk shortlist (`POST /api/jobs/:id/contacts/selection`) skip them and return `skipped: [{ contact_id, reasons, messages }]`.
  - **Individually,** approving (`POST /api/contacts/:id/review` or `PATCH /api/contacts/:id`) or shortlisting (`POST /api/jobs/:id/contacts/:contactId/selection`) answers `409 ACKNOWLEDGEMENT_REQUIRED` with the reasons, unless the body has `acknowledge: true`.
  - The acknowledgement is written to `audit_log` (`gated_approve_acknowledged` / `gated_shortlist_acknowledged`) with the reasons and scores, never names or emails.
  - All of this is enforced on the server. The client asks you to confirm, then retries with `acknowledge: true`. The Home "write emails" step uses the bulk endpoint and lists anyone it skipped.
- **Other selection rules:** rejected people can't be shortlisted (`CONTACT_REJECTED`). Bulk calls take up to 100 ids, only of that job's linked people (others come back as `not_linked`), and are rate-limited at `PEOPLE_BULK_LIMIT`, 20 a minute and 200 an hour. Skipping someone, or bulk rejecting, is never gated.

#### Same-name and duplicate handling (`contactService.upsertDiscovered`)

- A shared LinkedIn profile, email or GitHub username → the same person (`match_basis: 'strong'`).
- Otherwise a same-name person is joined only when that is **not uncertain**:
  - the same source already shows one of them (a re-run);
  - or exactly one contact at the company has the name, the name has two or more words, no LinkedIn or GitHub of theirs differs, and the roles are not in unrelated families (engineering vs recruiting, HR or sales).
  - Such a join is recorded as `match_basis: 'name'`. All its observations are kept and shown, and it is never counted as independent agreement.
- Everything else becomes a **separate** contact. Both carry `possible_duplicates: [{ contact_id, full_name, designation, reason }]`, and same-name contacts lower each other's identity score.
- A different email alone does not split people, because people often have several addresses: it is kept as a conflicting observation (M7.1).
- Rejection and "Delete and forget" suppression work as before.

#### Recalculation and caching (`scoring/scoringService.js`)

- **Identity and employment:**
  - recomputed on every write that changes a contact's evidence (discovery, edits, manual add, provider email, employment mark);
  - recomputed for same-name siblings when a person with that name is added, renamed or deleted (their stamp is cleared);
  - otherwise recomputed at most once a day, because recency depends on the date.
  - Reads (`GET /api/contacts/:id`, `GET /api/jobs/:id/contacts`) recompute only stamps that are missing, outdated or more than 24 hours old. Writes from scoring don't change `updated_at`.
- **Relevance:**
  - Each link stores a hash of every input: the person's title, department, location, notes and review status, their source snippets, the job's title, seniority, skills, department and category, the targeting used, and the AI result.
  - A read recomputes only links whose hash changed, so editing targeting, the job or a person recalculates on the next read, and nothing else is recalculated.
  - While a discovery run links people it scores them with the run's **targeting snapshot** (M7.4). Afterwards the scores follow the job's current targeting.
- **Measured** (in-memory SQLite, test container): 300 people with 1,500 observations took 253 ms on first read and 49 ms cached. 1,000 people with 5,000 observations took 594 ms first and 194 ms cached.

#### API additions (existing endpoints extended)

- `GET /api/jobs/:id/contacts`: each linked person gains `identity`, `employment`, `email_trust`, `relevance` (`{ score, components, reason, computed_at, ai_included }`), `gating` (`{ bulk_allowed, requires_acknowledgement, reasons, messages }`), `rank`, `selection` and `possible_duplicates`.
- `GET /api/contacts/:id` gains the same per-contact measures, and `jobs[].relevance`.
- New endpoints:
  - `POST /api/jobs/:id/contacts/review` and `POST /api/jobs/:id/contacts/selection` (bulk);
  - `POST /api/jobs/:id/contacts/:contactId/selection`;
  - `POST /api/contacts/:id/employment`.
- `POST /api/contacts/:id/review` accepts `acknowledge`.
- All are behind sign-in and CSRF and validated with strict zod schemas.

#### Known limitations

- English phrasing only for "former" and "now at" wording, which is matched next to the company's name. An unusual phrasing is missed, not guessed. A company name that is a common word can produce false matches in snippets.
- Recency uses when the app saw a source, not when the page was written.
- Name-only matching can still join two different people who share a full name, have compatible roles, and are the only ones with that name at the company. This is shown as "attached by name only" and the identity score doesn't count it as agreement. There is no merge or split action yet (M7.6).
- Identity and employment scores in `GET /api/contacts` (the all-contacts list) are the stored values. They are refreshed by the job and detail views, not on every list request.
- The shortlist exists on the server. Its UI, field-level badges and evidence popovers are M7.6.
- `contacts.confidence_score` and `job_contacts.confidence_score` (source reliability) are still written for compatibility but superseded by identity confidence.

### M7.6 Review and selection UI (implemented 2026-12-22)

M7.6 is the interface for the M7.5 measures. It adds no endpoints and no scoring changes. One server fix: bulk approve now skips people you rejected (reason `rejected`), as bulk shortlist already did; restoring a rejected person is a separate, individual action.

**Where:**
- **A job's "Discover contacts" page** (`/jobs/:id/discover`) is the review screen. People are listed in the server's order (`rank`): identity, then employment, then relevance, with rejected people last.
  - Each person shows one line with the four measures, each labelled separately (Identity, Employment, Email, Relevance), with tooltips explaining them.
  - Expanding a person shows each measure's reasons, the relevance components, the sources with their snippets, and possible duplicates.
  - Filters: role, email and LinkedIn as before, plus All, Shortlisted, Needs review, Approved, Needs a check (gated) and Rejected, with counts.
  - Checkboxes and a bulk bar: Shortlist, Skip, Clear shortlist, Approve, Reject (up to 100 at a time). The result lists who was skipped and the server's reason for each; skipped people stay ticked so you can review them one by one.
  - Individual actions: Shortlist / Remove from shortlist, Approve, Reject, or Restore for a rejected person (who has no Shortlist or Approve button), Write message (opens a draft; nothing is sent), Remove from job.
- **A contact's page** (`/contacts/:id`) adds a "Contact intelligence" card with the four measures, the email's evidence from the M7.1 field view, employment marking (Still works here / Left the company / Clear my mark), possible duplicates, and each linked job's relevance breakdown and shortlist status.
- **The Contacts list** uses the same acknowledgement dialog and offers Restore instead of Approve for rejected people.
- **Home** marks people who need a check with a "Needs a check" badge. Its "Write emails" step lists each skipped person with their own reason.

**Gating in the UI:**
- The server stays the judge. The UI never pre-filters people out of an action: it sends the request and shows the answer.
- A 409 `ACKNOWLEDGEMENT_REQUIRED` opens a dialog (replacing `window.confirm`) with the exact reasons, the identity score and the employment status. You must tick "I’ve checked this myself" before "Approve anyway" / "Shortlist anyway" is enabled; only then is the request retried with `acknowledge: true`, which the server writes to the audit log.

**Possible duplicates:** "Compare" loads both records with `GET /api/contacts/:id` and shows identity confidence, LinkedIn, email, GitHub, role, team and location side by side, each marked Match, Conflict or Not on both, with a verdict, shared source pages and each record's evidence. It is read-only: nothing is merged, split or deleted.

**Code:** `client/src/lib/peopleReview.js` (display of the measures, filters, order, selection, bulk and individual actions, duplicate comparison); `client/src/components/contacts/` (`Measures.jsx`, `PersonReviewRow.jsx`, `BulkActions.jsx`, `AcknowledgeDialog.jsx`, `DuplicateReview.jsx`).

**Limitations:**
- Client tests render static markup in Node (the project has no jsdom or Testing Library), so clicks are tested through the action functions with a fake API, and the screens were checked by hand in Chromium.
- There is no merge or split action for duplicates.
- The all-contacts list shows stored scores and no per-job measures.



### M7.7 Final validation, reliability and documentation (2026-12-22)

M7.7 checks M7.1–M7.6 together. It fixes one race, adds a warning for stale approvals, and documents the configuration. It changes no scoring algorithm, Gmail scope, consent requirement, email default or deployment.

**Architecture (as built):**
- **Evidence (M7.1).** Each person's fields come from `contact_observations`, each with its source and a trust label: `user_confirmed` > `verified` > `public` > `inferred`. What you type is your own observation, and discovery never overwrites it. "Delete and forget" stores keyed HMACs in `contact_suppressions` so that person is never re-created.
- **Discovery lifecycle (M7.2).** `POST /api/jobs/:id/people/runs` queues a `discover_people` task; the request itself runs nothing. The task runner claims it with a lease and records per-source progress.
  - Cancellation takes effect after the current source.
  - An expired lease is retried without duplicating people or charges.
  - A source failure is reported without failing the run.
  - The partial unique index `people_search_runs_one_active_per_job` allows one active run per job.
  - At most 25 discovery links per job (D8).
- **Budgets and consent (M7.3).** `provider_usage` and `provider_reservations` reserve credits before a call and settle them afterwards, so concurrent runs can't overspend.
  - Tavily is capped at 900 a month, with no paid fallback.
  - Hunter and Tomba need a key, their own consent and budget, and a per-contact confirmation. Background tasks can't reach them (checked against the import graph).
- **Targeting (M7.4).** `job_people_targets` holds your edits apart from the suggestions. A run records its targeting snapshot.
- **Scoring and gating (M7.5).** Four separate measures: identity, employment, email trust and relevance. Ranking is by identity, then employment, then relevance.
  - Weak identity (< 40), `possibly_former` and `former` are *gated*: approving or shortlisting them needs `acknowledge: true` and writes `gated_*_acknowledged` to the audit log.
  - Bulk actions skip gated and rejected people with a reason.
- **Review UI (M7.6).** The Discover page, the contact page and Home show the measures, the acknowledgement dialog and the duplicate comparison. The server is the only judge.

**Reliability fixes in M7.7:**
1. **Approval race (fixed).** The gate check used to run before, and outside, the write transaction: in `contactService.update` (approve), `reviewService.setSelection` and `bulkSelection` (shortlist). Evidence written in between, such as "left the company" or a rejection, could let a newly gated person be approved or shortlisted without acknowledgement.
   - Now the status read, the rejected check, `approvalGate.check(…, trx)`, the write and the audit row all happen in one transaction. The knex pool has one connection, so transactions are serialized.
   - `bulkReview` turns a per-person `ACKNOWLEDGEMENT_REQUIRED` or `CONTACT_REJECTED` into a skipped entry, so the rest of the batch continues.
   - Bulk approve passes `refuseRejected`, so a person rejected a moment earlier is never restored.
2. **Idempotent shortlist (fixed).** Repeating the same selection is a no-op: no second gate check and no second audit row. The rejected check still comes first.
3. **Stale approvals (warning only, as the owner decided).**
   - The campaign view (`contacts[].needs_check`, `available[].needs_check`) and `GET /api/outreach/:id` (`contact_needs_check`) return the current gating reasons, from `gating.needsCheck`.
   - The UI shows **Needs a check** (`components/contacts/NeedsCheck.jsx`) on the campaign page, the outreach composer and send panel, and Home's draft cards and Send step, including the send confirmation.
   - Approvals are never revoked, and drafting and sending are never blocked by it. Eligibility, approval, the recipient confirmation and `EMAIL_SENDING` are unchanged.

**Migration validation (in-memory, synthetic data; `test/m7Migrations.test.js`):**
- All 18 migrations apply, with `foreign_keys = 1`, an empty `foreign_key_check` and `integrity_check = ok`.
- The five M7 migrations roll back and forward twice with pre-M7 contacts, sources, links and review decisions present. That data is identical after each cycle.
- Re-running the backfills (M7.1 observations, M7.2 `link_source`) gives the same rows, with no duplicate observations.
- M7 data written after migrating is removed cleanly on rollback.
- The invariant indexes are present: the one-active-run index, the unique observation, suppression and usage indexes, and `tasks_active_dedupe_key`.
- No historical migration was changed. No migration was run against a file or production database.

**Security audit (no new findings above low):**
- **Sign-in and CSRF.** Every M7 read needs sign-in. Every M7 write needs sign-in, the `X-Requested-With` header and the session CSRF token (`m7Final` sweep). Rate limits on runs, provider actions, targeting and bulk actions are unchanged and tested in their own suites.
- **Sending.** `EMAIL_SENDING` is off unless it is exactly `enabled`.
- **Gmail scopes.** Exactly `openid email gmail.send`.
- **AI.** `AI_FALLBACK=none`, and Ollama is on `127.0.0.1`. There is no cloud AI without consent, and no AI in background tasks.
- **Paid providers.** Hunter and Tomba are refused (403) without consent, and refused before any network call.
- **Secrets and personal data.** No secret, token, recipient or name appeared in API responses or captured logs during the end-to-end run. Logs are redacted by pino `redact`.
- **Low.** The audit log records gating reasons and contact ids, which is personal metadata kept locally; this is acceptable.

**End-to-end (`test/m7Final.test.js`, fakes only):**
1. Job, targeting, a background run with progress (a second concurrent run is refused with 409), and the four measures.
2. A refused strong duplicate, and a same-name person shown as a possible duplicate rather than merged.
3. Shortlist, approve with acknowledgement, and reject. The rejected person stays rejected after a later run.
4. Drafts for approved people only. An unapproved draft is never sent.
5. Sending refused by default (`EMAIL_SENDING_DISABLED`, with no Gmail call). With the switch turned on for the test, it needs recipient confirmation and then sends exactly once to a fake Gmail.

**Test commands:**
- Everything: `npm test`.
- M7 only: `npm test --workspace server -- m7`.
- Production build: `npm run build`.

**Remaining limitations:**
- SearXNG is not implemented (D3).
- There is no merge or split for duplicates.
- Stale approvals are flagged but never re-gated.
- Client tests are static-markup renders, with no jsdom.
- Live provider behaviour (Tavily, Hunter, Tomba, Gmail) is covered only by mocks in this milestone.

**M7 completion checklist:**
- [x] M7.1 evidence and trust
- [x] M7.2 background runs
- [x] M7.3 budgets and consent
- [x] M7.4 targeting
- [x] M7.5 scoring and gating
- [x] M7.6 review UI
- [x] M7.7 race fix, stale-approval warning, migration, security and end-to-end validation, docs

## 6c. M8 Outreach

### M8.1 Outreach data model and interaction timeline (implemented 2026-12-22)

**Decision (approved).** There is no new interaction table. The timeline is a read model, one query over the records that already exist. Each logical interaction has exactly one owning record, and only that owner is shown. Mirrors are recognised by explicit relationships (ids, foreign keys, event types and a `source` tag), never by matching timestamps.

**Event ownership**

| Owner | What it owns | Entry types |
|---|---|---|
| `email_messages` | Every Gmail send attempt and its outcome, one row per attempt (unique idempotency key) | `email_sent`, `email_send_failed`, `email_send_unknown`, and the same with `followup_` for follow-up and referral emails |
| `outreach_events` | Drafting, editing, approval and status changes you record on a message | `draft_created`, `draft_regenerated`, `draft_edited`, `approved`, `marked_sent` ("Connection request sent" for a LinkedIn connection note), `followup_recorded` (LinkedIn only), `response_recorded`, `no_response_recorded`, `marked_unsuccessful` |
| `campaign_events` | Campaign-only facts | `connection_accepted`, `response_recorded`, `not_interested`, `closed` |

**Mirrors that are never shown** (mirror → owner):
- outreach `sent`, `send_failed`, `send_resolved` → that attempt's `email_messages` row. A user's resolution of an uncertain send is linked by `send_resolved.payload.email_id` and shown as the row's outcome: `confirmed_by_you` or `marked_not_sent`.
- outreach `followup_sent` on an email outreach → the follow-up's `email_messages` row (`followup_id`).
- campaign `email_sent` → the `email_messages` row. Its note holds the recipient address, so it is never read.
- campaign `drafts_generated` → outreach `generated`.
- campaign `reply_recorded` (the campaign syncing a reply you recorded on the message) → outreach `marked_replied`.
- campaign `connection_sent` → outreach `marked_sent_manually`.
- campaign `referral_sent` → outreach `followup_sent` (LinkedIn).
- outreach `marked_replied` / `marked_unsuccessful` written by a campaign action → campaign `replied` / `not_interested`. Since M8.1, `outreachService.setStatus` tags each status event with `payload.source`, either `outreach` or `campaign`; the HTTP route cannot set it. Older events have no tag; they are treated as mirrors when the same contact has the matching campaign event in the campaign for the same job.

**Never shown (internal or noisy):** `claim_dismissed` (its payload holds claim text), `followup_scheduled`, `followup_drafted`, `followup_skipped` and `referral_drafted`.

**Fields.** Each entry is built from an explicit allowlist: `id` (`email-N`, `event-N` or `campaign-N`), `type`, `label`, `occurred_at` (ISO, UTC), `channel`, `outcome`, `job {id, title, company}`, `campaign_id`, `outreach_id`, `contact_id` and `note`. The note is read only from events whose note you typed, and is capped at 280 characters. The query never selects these fields: bodies, subjects, recipient or sender addresses, errors, Gmail ids, idempotency keys, claim text, AI instructions or any other payload field.

**APIs.** All three are read-only, need a signed-in session, and fall under the global `/api` rate limit. Their query parameters are validated with zod.
- `GET /api/contacts/:id/timeline?job_id&cursor&limit` returns `{ contact_id, summary, items, next_cursor }`. The `summary` has one entry per job: its job, the outreach status on each channel, the campaign state and the last interaction.
- `GET /api/jobs/:id/outreach-timeline?contact_id&cursor&limit` returns `{ job_id, items, next_cursor }`.
- `GET /api/jobs/:id/campaign/timeline?cursor&limit` returns `{ job_id, campaign_id, items, next_cursor }`. If the job has no campaign, `campaign_id` is null and the list is empty.
- Errors:
  - An unknown contact or job, including in the `job_id` or `contact_id` filter, returns 404.
  - Malformed ids, a malformed cursor or a `limit` outside 1–100 return 400.

**Pagination and ordering.** Entries are sorted newest first by `occurred_at`, then rank, then source, then record id. Pagination uses a keyset cursor, so a page never repeats or skips an entry when new ones arrive.
- `limit` defaults to 25, with a maximum of 100.
- The cursor is opaque: base64url JSON `{t, r, s, i}`, checked against a strict schema. `t` must be exactly the stored form `YYYY-MM-DD HH:MM:SS`, because it is compared as text.
- Rank sets the logical order of entries that share a timestamp, which SQLite stores to the second: drafting and approval 20 < sending or marked sent 40 < connection accepted 50 < follow-up 60 < response or status mark 70 < not interested 80 < closed 90. Within one rank and source, the record id keeps the real order.

**Migration `20261223000019_outreach_timeline.js`** (reversible; it adds indexes only):
- Indexes on `outreach_events (outreach_id, created_at)`, `email_messages (outreach_id, created_at)`, `campaign_events (campaign_contact_id, created_at)` and `campaign_contacts (contact_id)`.
- A partial unique index `outreach_events_one_sent_per_outreach`, which allows at most one `sent` event per outreach.
- Before creating anything, it checks for an outreach that already has more than one `sent` event. If it finds one, it stops with a message that names the outreach and changes nothing.

**Atomic send recording.** The Gmail call cannot be part of a database transaction, and nothing claims it is. What is atomic is the database recording that follows a confirmed Gmail success:
1. Gmail accepts the email.
2. In one transaction, the app records:
   - The email row as `sent`, with its Gmail ids.
   - For a first email: the outreach as `sent`, its single `sent` event, and the first follow-up.
   - For a follow-up email: the follow-up as `sent`, its `followup_sent` event and the next due date.
3. If the transaction fails, all of it rolls back:
   - The email row stays `sending`, keeps the Gmail ids, and carries a note asking you to check Gmail "Sent".
   - The API returns `SEND_RECORDING_FAILED`.
   - Nothing is resent: the next attempt returns `SEND_IN_PROGRESS` until you resolve it.

Other send outcomes:
- **Definite failure** (Gmail said no): the row is recorded as `failed` and the outreach is never marked sent. Its idempotency key is released, so a retry is a new attempt that you start yourself.
- **Unknown outcome** (for example, a lost connection): the row stays `sending` and is never retried automatically. You resolve it explicitly with `POST /api/outreach/:id/emails/resolve`, which also runs in one transaction. "Sent" records everything listed in step 2. "Not sent" marks the row failed and releases the key. "Not sent" is refused (409 `GMAIL_CONFIRMED_SENT`) for an email Gmail returned a message id for, since Gmail confirmed it was sent; the send panel then offers only "It was sent". This keeps a sent email from ever being sent again.

Unchanged: the send checks (approval, eligibility, the recipient confirmation, `EMAIL_SENDING`, the daily limit), idempotency keys, Gmail scopes and the M7 safeguards.

**UI.** The contact page has an **Outreach history** card (`InteractionTimeline.jsx`):
- Entries are newest first and grouped by day.
- Each entry shows an icon and a label, the time, a link to the job, a channel badge, an outcome badge and your note.
- A summary lists each job, and a job filter appears when the person is linked to more than one job.
- "Load more" fetches the next page.
- It has loading, empty and error states, with a retry on error.
- It shows only the allowlisted fields: never a body, subject or address.

**Tests:**
- `server/test/m8Timeline.test.js` (16): the three timelines, ordering and pagination, every mirrored pair, legacy records, ids and cursors, sign-in, sensitive-field exclusion, and migration rollback and reapplication with data, including the duplicate guard.
- `server/test/m8SendRecording.test.js` (12): a send recorded once, retries, two simultaneous resolutions, refusing "not sent" for an email Gmail confirmed, the unique `sent` index, follow-up completion, definite failure, unknown outcome and its resolution, the crash gap for the first email, the resolution and a follow-up, and sending off by default.
- `client/src/lib/__tests__/timeline.test.js` (14), including which choices are offered for an email with an unknown outcome.

All of these use synthetic data, an in-memory database and a fake Gmail.

**Known limitations:**
- Timestamps are stored to the second.
- Rank orders entries in the same second by logical stage, not by wall-clock order across tables.
- The timeline shows what the app recorded. It does not read Gmail, so a reply is shown only once you record it.

### M8.2 Follow-up scheduling and reminders (implemented 2026-12-22)
Follow-ups now have an exact due time, and the app shows reminders for them. Reminders are in-app only. Nothing is ever sent because a follow-up is due: you still open it, write or generate it, approve it, and send it after confirming.

**Data model** (migration `20261224000020_followup_due_at.js`):
- `followups.due_at` is a UTC timestamp, stored like every other time (`YYYY-MM-DD HH:MM:SS`), with an index on `(status, due_at)`.
- Existing rows are backfilled to 09:00 server time on their `due_date`.
- `due_date` is kept and written alongside `due_at`, as the day in your time zone, so older queries and `outreach.next_followup_at` still work.
- Rolling back drops the column and the index and keeps every record.

**Times and time zones** (`server/src/services/followups/schedule.js`):
- The browser sends its IANA time zone (`tz`) and ISO times with an offset.
- The server works out "today" in that zone with a DST-safe conversion. An unknown or missing zone falls back to the server's zone.
- Times you choose must be in the future (a minute of leeway) and at most 5 years ahead.
- A date-only value means 09:00 local time on that day; a date before today is refused.
- Automatic scheduling (after a send) is due `followup_interval_days` later, at the same time of day.

**Sections:**
- **Overdue:** open (pending, drafted, approved), due before now.
- **Today:** open, due between now and the end of your local day.
- **Upcoming:** open, due later.
- **Completed:** sent or completed.
- **Skipped.**
- Open sections are ordered oldest first; done sections newest first. Paging is by keyset on `(time, id)`.
- Follow-ups for contacts you rejected are left out of the open sections, the counts, the badge and the dashboard count. The contact's own card still lists them, marked.

**Rules:**
- One open follow-up per thread. Scheduling again returns the open one unchanged.
- Reschedule and snooze move the same record. Setting the same time again changes nothing and writes no event.
- Complete, skip, reschedule and snooze need an open follow-up; on a completed or skipped one they are refused with 409. "Reopen" is the only way back.
- Reopen works only for completed or skipped follow-ups, never sent ones. The conversation must still be sent or waiting for a reply, the contact not rejected, and no other follow-up open. A reopened follow-up is `pending`, or `drafted` if it has text, so it needs approving again.
- A follow-up you skipped ends the campaign's automatic follow-ups for that thread. You can still schedule one yourself.
- Deleting a contact removes their outreach and follow-ups (foreign-key cascade). A contact with sent emails can't be deleted, only rejected.

**Timeline (keeps M8.1's ownership and de-duplication):**
- Shown at rank 60: `followup_scheduled` only when you scheduled it (`payload.source = 'you'`), `followup_skipped` and `followup_reopened`.
- Automatic scheduling (`source = 'app'`, or no source before M8.2), `followup_rescheduled` and `followup_snoozed` are recorded but not shown.
- Skip reasons are never shown.

**API (sign-in, CSRF on writes, zod, the global rate limit):**
- `GET /api/followups?section=overdue|today|upcoming|completed|skipped|open&tz&contact_id&job_id&channel&cursor&limit` returns `{ section, items, next_cursor }`. Items have listed fields only: no subject, body, address, skip reason or Gmail ids. Without `section`, the older list is unchanged.
- `GET /api/followups/summary?tz&contact_id&job_id` returns `{ overdue, today, upcoming, completed, skipped, due }`.
- `PATCH /api/followups/:id` takes `{ due_at, tz }` (or the older `due_date`).
- `POST /api/followups/:id/snooze` takes `{ days: 1–30 }` or `{ until }`.
- `POST /api/followups/:id/reopen` takes `{ due_at? }`.
- `POST /api/outreach/:id/followups` takes `{ due_at, tz }`.
- `GET /api/dashboard/summary` accepts `tz` for its "follow-ups due" count.

**Client:**
- The Follow-ups page (`/followups`, filters in the URL) and the dashboard's Follow-ups tab share `FollowupBoard`. It has five sections with counts and these actions: Open (the existing editor), Complete, Snooze (1 day, 3 days, 1 week), Reschedule, Skip, Reopen, History (the contact's outreach history) and Job.
- `ScheduleDialog` takes a local date and time and blocks past times.
- The contact page has a Follow-ups card: the next one, the others, Schedule, and a link to all of them.
- The Dashboard pill in the top bar shows a badge with the number overdue or due today.
- The badge and the lists refresh when the app opens, when you return to the window, and after any follow-up change. There is no polling, background job, browser notification, email or push.

**Tests:**
- `server/test/m8Followups.test.js` (23): time-zone conversion across UTC−8, UTC and +5:30 and a DST change; validation; automatic and manual scheduling; sections by time zone with a pinned clock; done sections; row fields and excluded sensitive data; filters and paging; the dashboard count; reschedule, snooze, complete, skip and reopen, including repeats; the campaign stopping after a skip; rejected and deleted contacts; no Gmail call from anything here; sign-in and CSRF; and the migration.
- `client/src/components/followups/__tests__/followups.test.jsx` (13).
- Updated: `followups.test.js` and `campaign.test.js` now set past due times in the database, because the API refuses them. The suites that roll back by count have one more step.

**Known limitations:**
- Due status is worked out when you look. Nothing happens at the due time itself.
- Times you pick are converted to UTC by your browser, so a time that doesn't exist on a DST change day is adjusted by the browser. The server converts local times itself only for 09:00 (date-only values) and for day boundaries. If a boundary falls in a skipped hour, it uses the hour before.
- Times are to the minute in the UI and to the second in the database.

### M8.3 Reply tracking and response management (implemented 2026-12-23)
Two parts. **Phase A** works with the default send-only Gmail permission. **Phase B** adds optional reply detection through `gmail.metadata`, requested only after an explicit **Enable reply detection** click and an explanation. Nothing in M8.3 sends, drafts, calls the AI or schedules anything because of a reply; detection can only stop a send.

**Phase A (manual replies):**
- `POST /api/outreach/:id/status` accepts `replied_at` (ISO with offset) with `status: 'replied'`. A time more than a minute in the future (`REPLY_IN_FUTURE`) or more than a day before the send (`REPLY_BEFORE_SEND`) is refused; on another status it is a 400.
- A reply (yours, the campaign's or detected) closes open follow-ups with `status = 'skipped'` and `skip_reason = 'reply'`. API rows expose `closed_by_reply` (the reason itself is never returned) and the UI shows **Closed by reply**. Reopening is still refused while the conversation is replied. Not interested / unsuccessful still close them without a reason.
- Outreach and dashboard rows carry the first sent email's `gmail_thread_id` for **Open in Gmail** (client-side link, hex ids only).
- UI: **Record reply** dialog (day + note), reply badges on follow-up rows, the dashboard Replies tab, the message page and a new contact-page **Replies** card; Settings and the Replies tab state when detection is off.

**OAuth:** `GMAIL_SCOPES` is unchanged (`openid email gmail.send`). `POST /api/gmail/oauth/start` with `{ enable_replies: true }` (strict body) is the only request that adds `gmail.metadata`. Granted scopes are stored filtered to the known ones; `GET /api/gmail/status` adds `can_read_replies`. Declining keeps a send-only connection.

**Data model** (migration `20261225000021_reply_tracking.js`):
- `email_replies`: `outreach_id` (cascade), `gmail_message_id` (unique), `gmail_thread_id`, `from_email` (lower-cased), `received_at` (from `internalDate`), `kind` (reply / other_sender / auto_reply / bounce), `status` (confirmed / needs_review / dismissed), `match_reason`, `reviewed_at`. No subject, snippet, body or other header.
- `gmail_sync_runs`: trigger (manual / on_open / pre_send), status (running / ok / partial / failed), counts, safe `error_code`. A partial unique index allows one `running` row; the last 50 runs are kept.
- `outreach.reply_checked_at`.
- Rollback drops all three and keeps every earlier record (tested twice with data present). Suites that roll back by count have one more step.

**Gmail client** (`integrations/google.js`, `gmailThreadMetadata`): `GET users/me/threads/{id}?format=metadata` with six `metadataHeaders` and a field mask. Errors map to codes only: 401 `GMAIL_RECONNECT_REQUIRED`, 403 `READ_SCOPE_MISSING` (or `GMAIL_RATE_LIMITED` for a rate-limit reason), 404 thread skipped, 429 `GMAIL_RATE_LIMITED`, 5xx / network `GMAIL_UNAVAILABLE`, other `GMAIL_READ_FAILED`. Gmail's message text never leaves the function.

**Matching** (`services/replies/replyMatching.js`, pure):
- Excluded: our own message ids, `SENT` / `DRAFT` labels, messages from the connected account, messages more than 5 minutes before the first send.
- Bounce: from `mailer-daemon` / `postmaster`, or `multipart/report`. Automatic: `Auto-Submitted` other than `no`, `X-Autoreply`, `X-Autorespond`, `Precedence` auto_reply / bulk / junk / list. Both go to review.
- Confirmed only for a non-automatic message whose `From` address equals the contact's email exactly (case-insensitive) in a thread linked to one conversation. Everything else (other sender, no address, shared thread) is `needs_review`.

**Sync** (`services/replies/replySyncService.js`):
- Threads: sent emails with a thread id from the last 90 days whose conversation is sent / no response, or replied in the last 30 days; oldest-checked first; at most 200.
- One run at a time (409 `SYNC_RUNNING`; a run older than 10 minutes is marked `INTERRUPTED`), a 60-second manual cooldown (429 `SYNC_COOLDOWN`), on-open skipped when the last success is under 15 minutes old, and `POST /api/replies/sync` has its own rate limit (6/min, 60/h).
- Each thread is recorded in one transaction. A Gmail message id is inserted once; a message already stored is never reclassified, so your decisions stand. A new confirmed reply on a sent / no-response conversation sets `replied`, `replied_at = received_at`, closes open follow-ups by reply, writes a `marked_replied` event with `{ source: 'gmail', reply_id }` and refreshes `next_followup_at`. Statuses you set (replied, unsuccessful) are never changed. Campaign rows follow through the existing sync on view.
- A partial run (stopped by an error after some threads) keeps what it recorded.

**Pre-send check:** before an email follow-up is reserved, when detection is on and the thread id is known, the thread is checked and recorded. A newly confirmed reply → 409 `REPLY_DETECTED` (the follow-up closes by reply); a message awaiting review that arrived after your last email → 409 `REPLY_NEEDS_REVIEW`. Nothing is reserved or sent. A revoked connection (401) stops the send; other read errors let the send go ahead as before M8.3 (fail-open, recorded as a failed `pre_send` run). The M8.1 atomic send recording, idempotency and daily limits are unchanged.

**Timeline source 4** (`email_replies`, rank 70, id prefix `reply-`): confirmed → **Reply received**; needs_review → "Automatic reply received / Delivery failure reported / Message from someone else in the thread / Possible reply: needs your review"; dismissed rows are hidden. The detection mirror event (`marked_replied` with `source = 'gmail'`) is hidden, so a detected reply appears once; a reply you recorded yourself is a different fact and is shown too. The cursor's source range is now 1–4. No address, subject or Gmail id is shown.

**API (sign-in, CSRF on writes, zod):**
- `GET /api/replies/sync-status` → `{ available, reason, last_run, last_success_at, pending_review }`.
- `POST /api/replies/sync` `{ trigger: 'manual' | 'on_open' }` → `{ ran, reason? , run? }`.
- `GET /api/replies?status&contact_id&outreach_id&cursor&limit` (default: needs_review and confirmed). Items: listed fields only, no Gmail message id.
- `POST /api/replies/:id/confirm` (from review or dismissed; repeat-safe) and `POST /api/replies/:id/dismiss` (from review; repeat-safe; a confirmed reply → 409 `REPLY_CONFIRMED`).

**Client:** `ReplyDetectionPanel` (status, last check, error text, Check for replies, Enable reply detection), `EnableReplyDetectionDialog` (what is read / never read, then Continue to Google), `ReplyReviewList`, `ContactReplies`, `RecordReplyDialog`, the `useReplyDetection` hook (on-open check once per mount, no polling), and the follow-up editor refreshing after a pre-send 409.

**Tests:** `server/test/m8Replies.test.js` (53, fake Google with metadata fixtures, no live Gmail) and `client/src/components/replies/__tests__/replies.test.jsx` (14).

**Known limitations:**
- Gmail's web URL for a thread (`#all/<threadId>`) is not a documented API; Open in Gmail is best effort.
- A reply sent from a different address than the one on file (a personal address, an alias) is held for review, never confirmed automatically.
- Detection runs only when you look (or before a follow-up send); a reply is not noticed while the app is closed.
- If Gmail can't be read just before a follow-up send (other than a revoked connection), the send goes ahead as it did before M8.3.
- `gmail.metadata` is a restricted scope: fine in Testing mode for your own account, where refresh tokens expire after 7 days.


---

### M8.4 Campaign analytics and performance (implemented 2026-12-23)
Read-only figures from stored records. No table, view, migration or materialised summary was added: everything is computed per request.

**Code:** `repositories/analyticsRepository.js` (SELECTs only: ids, statuses, timestamps, flags; never names, addresses, subjects, bodies, notes or Gmail ids), `services/analytics/analyticsService.js` (every definition, as pure functions), `routes/analytics.js` mounted at `/api/analytics` (GET only, behind sign-in). Analytics never calls `campaignService.view()` / `sync()` (they write), the send path or Gmail. `campaign_contacts.state` is used only for `not_interested`, which only you set.

**Endpoints** (all take `from`, `to` as local `YYYY-MM-DD`, inclusive, and `tz`; an unknown zone is a 400, no zone means the server's; strict query schemas):
- `GET /overview?job_id`: campaigns, totals, funnel, email, linkedin, followups, outcomes, data_notes. `job_id` narrows to that job's campaign contacts.
- `GET /trends?interval=day|week|month&job_id`: buckets of first_emails, followup_emails, replies and followups_done. Defaults to the last 30 days, 12 weeks or 12 months. At most 366 days, 260 weeks or 120 months (400 `TOO_MANY_BUCKETS`). Weeks start on Monday. Days are your local days (DST-safe through `zonedToUtc`).
- `GET /campaigns?sort=started_at|enrolled|emails_sent|replied|reply_rate&dir&cursor&limit≤100`: one row per campaign, keyset-paged on (sort value, id). Hidden rates sort last.

**Definitions:**
- **Sent email:** `email_messages.status = 'sent'`, dated by `sent_at`. First email = no `followup_id`; follow-up email = has one. Drafts and approvals are never "sent".
- **Failed attempts:** `failed` rows (retries count each). **Not delivered:** email conversations with a failed attempt and no sent email. **Needs your check:** `sending` rows (outcome unknown), never sent or failed.
- **Confirmed reply (per conversation, never per message):** status `replied`, or `unsuccessful` with `replied_at` set and no `marked_no_response` event after the last `marked_replied` event (decision 3: replied → unsuccessful still counts, replied → no response is a correction). `email_replies` awaiting review or dismissed never count. **Detected** = first `marked_replied` event has `source: 'gmail'`; otherwise **recorded by you**.
- **Reply rate:** replied ÷ email conversations whose first sent email is in the range. `null` and `reply_rate_hidden` when that base is under 5 (decision 4). The same minimum applies to the follow-up completion rate.
- **Time to first reply:** median and mean of `replied_at` − first `sent_at`, clamped at 0 (a reply day you pick can precede the send by up to a day). A reply you recorded without a day is dated when you marked it: counted in `approximate_n`.
- **Totals → confirmed replies:** replied conversations (any channel) with `replied_at` in the range.
- **Funnel:** campaign contacts enrolled in the range, people currently rejected left out and counted (`rejected_excluded`). Stages: Enrolled → **Approved now (current state)** → Email sent (the campaign contact's email conversation has a sent row) → Confirmed reply. LinkedIn is reported apart.
- **Approval history:** none is stored. Ordinary approvals are not audited and contacts have no approval time. The send guard has required `review_status = 'approved'` at send time since Gmail sending was added, but a person can be moved back to pending later. So stage 2 is the current state, and `nested` is true only when no emailed person is currently unapproved (`exceptions.sent_not_currently_approved`). `replied_without_sent_email` reports conversations marked replied with no sent email (manual marks).
- **Follow-ups:** scheduled by `created_at`; sent / completed / skipped by you / closed by a reply by `completed_at` in the range; open and overdue are current figures without rejected people (as in M8.2). Completion rate = (sent + completed) ÷ (sent + completed + skipped by you). A snoozed or rescheduled follow-up is one row, so one follow-up.
- **Outcomes:** `not_interested` (campaign state), and applications currently at interviewing or offer for jobs with a campaign, with `attribution: 'unavailable'` (decision 2). They are not a funnel stage.
- **Campaign counts:** draft and active only; paused and completed are not tracked (decision 1). `duration_days` = `started_at` to the latest sent email or reply.

**Performance:** each endpoint loads minimal rows with five queries and aggregates in JS. The first send time is computed from the email rows (a correlated MIN per conversation was O(n²) on SQLite). Trend bucketing converts one bucket start per bucket and binary-searches records. Test: 5,000 conversations, 20,000 emails, 50 campaigns, all three endpoints under 100 ms here (budget 1 s).

**Client:** Dashboard tab **Performance** (`components/analytics/PerformanceSection.jsx`), `CampaignTable.jsx`, SVG/CSS charts in `charts.jsx` (no chart library: decision 8; categorical slots 1–2 of the validated reference palette, separate light and dark steps, legend for two series, hover and focus readout, **Show as table**), and `CampaignPerformanceStrip.jsx` on started campaign pages (`overview?job_id`, all time; it renders nothing until it loads, so the page never waits). Range presets are computed in your browser's zone and sent with `tz`. The existing dashboard summary keeps its server-local behaviour (decision 7).

**Tests:** `server/test/m8Analytics.test.js` (28): definitions, retries, duplicates, decision 3, rate minimum, time to reply, funnel and its not-nested case, job scope, campaign statuses, outcomes, empty data, follow-ups, UTC / Asia/Kolkata / America/Los_Angeles DST, Monday weeks, months, validation, sorting and paging, sign-in, field allowlists, read-only (table snapshot before and after, no Google request, `view()` never called), records from the real send path, and the large dataset. Client: `components/analytics/__tests__/analytics.test.jsx` (10) plus the dashboard and shell tests updated for the fifth tab.

**Known limits:** no approval history (above); campaign attribution of applications is unavailable; `cc.state` other than not_interested is not used because it is synced lazily; LinkedIn replies are only your own marks; deleting a contact cascades its outreach, so its history leaves the figures.

### M8.5 End-to-end validation, reliability and documentation (2026-12-23)
A validation milestone: no new feature.

**End-to-end journeys** (`server/test/m8EndToEnd.test.js`, HTTP API only, fake Google that refuses any host it doesn't model):
- **A:** contact review, a campaign, an edited draft, approval, a confirmed send recorded atomically, on the timeline, in campaign stats and analytics.
- **B:** follow-up scheduled on send, snooze, reschedule, complete, skip, reopen. Never duplicated. The campaign's sequence adds follow-up #2 only after #1 is done. Counts agree across the Follow-ups summary and analytics.
- **C:** exact-match reply, ambiguous and automatic messages held for review, confirm and dismiss, repeated checks with no duplicates, campaign states, the timeline and analytics.
- **D:** concurrent sends (one Gmail call), an unknown outcome blocks every resend path, a recording failure after Gmail confirmed is never resent, replies or review items stop a follow-up, missing read permission keeps the pre-M8.3 behaviour, a revoked connection stops the send.
- **E:** analytics over records the journeys wrote: global vs campaign scope, failed and unknown sends, time zones, sorting and paging, no record change, no Google request.

**Fix:** Knex put a failed query's SQL with its bound values into the error message, so an unexpected database error could write an address, a name or message text into the server log through the 500 handler. `compileSqlOnError: false` (knexfile) keeps `?` placeholders instead. Regression test included; it fails without the fix.

**Documented:** backups and restore (copy all `app.db*` files together), migrations on start, the `migrate:rollback` hazard (it undoes the whole last batch, usually every table), token key loss, the optional `gmail.metadata` scope in DEPLOYMENT, and an M8 summary in SETUP section 14.

**Rollback checks:** the three M8 migrations, rolled back one at a time on a populated database and re-applied, keep every record.

## 7. Risks, assumptions and open questions

### Risks

1. **Small-model quality.** 3–4 B models produce weaker writing and more JSON slips. Mitigations: rules-first extraction, schema-constrained decoding, zod, the guardrail, and an optional manual "quality" path.
2. **RAM pressure (8 GB).** Running Ollama, a browser and Vite together may swap. Use `npm start` (built client) rather than dev mode when using the model heavily; one model loaded at a time.
3. **Unverified real integrations.** Gmail OAuth/send, Gemini and Tomba have only been tested against fakes. Do a first real run before relying on them. (M6, section 6a: still true for Gmail and Ollama; the board adapters were validated on recorded live data.)
4. **Email deliverability and reputation.** Cold emails from a personal Gmail can be flagged. Keep low daily caps (10 by default), personalised content and opt-in attachments.
5. **Search provider availability.** Google CSE and Bing have been retiring or restricting their APIs, and free tiers change. Verify current terms. Self-hosted SearXNG avoids keys but depends on upstream engines.
6. **Compliance.**
   - LinkedIn data is limited to search-engine snippets; LinkedIn is never fetched or automated.
   - Respect robots.txt (already) and site terms.
   - Store only professional, publicly published contact data with provenance.
   - Honour any opt-out or reply asking to stop.
7. **Gmail restricted scopes.** Reply detection needs a restricted scope. That is fine for a personal Testing-mode app, but Testing mode refresh tokens expire after 7 days (already documented in `GMAIL_SETUP.md`).
8. **Recent UI refactor drift.** The dashboard and navigation changes on 10 Dec diverged from the documented M8 behaviour. Confirm the intent before re-wiring.
9. **Tests not executed in this audit.** Claims of "tested" mean that tests exist and were read, not that they passed today.

### Assumptions

- Personal use on one Windows laptop; the app binds to localhost only.
- The user will install Ollama and pull models themselves.
- Company watchlists are curated manually (no crawling of job boards).
- "Explicit approval" means a per-message human action recorded in the DB.

### Open questions for the owner

1. Was removing Dashboard metrics, Applications and Companies from the navigation intentional, or should they come back?
2. Is it acceptable to add an opt-in `gmail.readonly` scope for reply detection, given the 7-day token expiry in Testing mode?
3. Should approved messages be allowed to send automatically inside a chosen time window, or must every send be a click?
4. Should HR/recruiting generalists be included in discovery by default (HAPPPY does)?
5. Is running SearXNG locally (Docker or Python) acceptable for free search?
6. Which job markets or locations matter (India, global)? This affects which ATS/feeds to add first.
7. Exact GPU: 4 GB or 6 GB RTX 3050? Run `nvidia-smi` to check, because 6 GB makes 7 B models viable.
