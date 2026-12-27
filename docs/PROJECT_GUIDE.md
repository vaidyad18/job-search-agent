# Job Outreach Agent: the complete guide

This document explains the whole project end to end:
- **What** it does.
- **How** each part works internally.
- **Why** it was built that way.

It's written for two kinds of reader: someone who wants to understand the product, and a developer who wants to change the code. For installation steps, see [SETUP.md](SETUP.md). For Gmail credentials, see [GMAIL_SETUP.md](GMAIL_SETUP.md). For a terse development log, see [PROJECT_CONTEXT.md](../PROJECT_CONTEXT.md).

---

## Contents
1. [What the project is](#1-what-the-project-is)
2. [The end-to-end journey](#2-the-end-to-end-journey)
3. [Principles that shape every decision](#3-principles-that-shape-every-decision)
4. [Architecture](#4-architecture)
5. [Data model](#5-data-model)
6. [Module by module: what, how, why](#6-module-by-module-what-how-why)
   - 6.1 [Profile & resume](#61-profile--resume)
   - 6.2 [Job intelligence (adding a job)](#62-job-intelligence-adding-a-job)
   - 6.3 [Companies and domain resolution](#63-companies-and-domain-resolution)
   - 6.4 [Contact discovery](#64-contact-discovery)
   - 6.5 [Email discovery](#65-email-discovery)
   - 6.6 [Contact verification, ranking and eligibility](#66-contact-verification-ranking-and-eligibility)
   - 6.7 [AI outreach generator and the fact-check guardrail](#67-ai-outreach-generator-and-the-fact-check-guardrail)
   - 6.8 [Gmail integration](#68-gmail-integration)
   - 6.9 [LinkedIn manual assist](#69-linkedin-manual-assist)
   - 6.10 [Follow-ups](#610-follow-ups)
   - 6.11 [Outreach campaigns and the state machine](#611-outreach-campaigns-and-the-state-machine)
   - 6.12 [Applications tracker](#612-applications-tracker)
   - 6.13 [Dashboard](#613-dashboard)
   - 6.14 [Settings](#614-settings)
7. [The AI layer](#7-the-ai-layer)
8. [External services](#8-external-services)
9. [Security model](#9-security-model)
10. [Frontend](#10-frontend)
11. [API reference](#11-api-reference)
12. [Testing](#12-testing)
13. [Configuration reference](#13-configuration-reference)
14. [Running the project](#14-running-the-project)
15. [Known limitations and honest expectations](#15-known-limitations-and-honest-expectations)
16. [How to extend it](#16-how-to-extend-it)
17. [Glossary](#17-glossary)

---

## 1. What the project is

The **Job Outreach Agent** is a personal, local-first web application that automates the repetitive parts of a job search. Given a job posting URL, it:

1. **Understands the job.** It extracts the company, role, full description, skills, experience, salary, location, work mode and more.
2. **Finds the right people.** It looks for engineering managers, tech leads and engineers at that company, together with their LinkedIn profiles and any *publicly published* professional email addresses.
3. **Writes personalised outreach.** It drafts LinkedIn connection notes, referral requests and emails, using only facts from your own profile, the job description and the recipient's public details.
4. **Sends email through your Gmail.** It does this only after you approve each message and confirm each recipient.
5. **Guides you through LinkedIn.** You copy the message and open the profile, and the app records what you confirm. It never touches LinkedIn itself.
6. **Tracks everything.** That means applications, outreach, replies and follow-ups, through a per-contact campaign state machine and a dashboard.

**Who it's for:** one person running their own job search on their own laptop. It isn't a multi-user SaaS product or a bulk mailer.

**Why it exists:** a good job search involves the same steps for every opening: reading the JD, finding who to contact, writing a tailored note, remembering to follow up. These steps are slow and error-prone by hand. The app automates the parts that can be automated *safely* and leaves the parts that must stay human (LinkedIn actions, the final "send") to you.

---

## 2. The end-to-end journey

```
Paste job URL ─► Extract job ─► Save ─► Discover people & emails ─► Approve contacts
      │                                                                   │
      ▼                                                                   ▼
 (fallback: paste JD)                                     Start Outreach Campaign
                                                                          │
                     ┌────────────────────────────────────────────────────┤
                     ▼                                                    ▼
           LinkedIn (you act)                                   Email (app acts after approval)
   note drafted → you send → "I sent it"                 draft → approve → confirm → Gmail send
   → "They accepted" → referral drafted                              │
   → you send → "I sent it"                                          ▼
                     │                                      follow-up scheduled
                     ▼                                               │
              follow-ups (one at a time, max N) ◄────────────────────┘
                     │
                     ▼
        Replied / Not interested / Closed  → sequence stops on every channel
```

Step by step, as the user sees it:

1. **Set up once.** Fill in **Profile & Resume**: upload a resume, extract it and review the result. In **Settings**, choose the daily email limit and follow-up interval, and decide whether to allow sending profile data to the AI provider. Connect Gmail.
2. **Jobs → Add job.** Paste the posting URL and click **Extract job**. Review the compact summary (company and role are editable) and click **Save job**. If the URL can't be read (LinkedIn/Indeed pages, JavaScript-only sites), you get a clear error and a button to paste the description instead.
3. **Job → Find contacts.** Run discovery. The table shows each person's role level, LinkedIn link, email with its verification badge, source, relevance score and a reason. Approve the people you want to contact.
4. **Job → Outreach campaign → Start Outreach Campaign.** Drafts are generated for each selected contact. Approve the clean ones and fix flagged ones in the composer.
5. **Review & start campaign.** Tick which emails to send now. They go out through Gmail. LinkedIn notes become a checklist of actions for you.
6. **Work the checklist.** For LinkedIn, copy the message, open the profile, send it, then click "I sent it" and, later, "They accepted". For email, nothing more is needed.
7. **Follow-ups** appear when due. Draft them (AI or manual), approve and send. Mark **Replied** or **Not interested** whenever someone responds, and the sequence stops.
8. **Applications and Dashboard** show where every job and conversation stands.

---

## 3. Principles that shape every decision

These rules are deliberate. Most of the "why" in this document traces back to one of them.

| Principle | What it means in code |
|---|---|
| **Never fabricate** | No invented people, LinkedIn URLs, emails, experience, numbers or relationships. AI output is *checked against source text* before it is kept. Missing facts stay empty and are marked *Not found*. |
| **Every fact is traceable** | Contacts carry `contact_sources` rows (URL, evidence snippet, fields supported). Job fields carry `field_meta` (explicit / inferred / not_found, confidence, source). Outreach claims cite fact ids. |
| **The human approves; the app executes only via supported APIs** | Emails need approval plus per-recipient confirmation. LinkedIn is never automated: the app only records what you confirm. |
| **Verified ≠ found** | Emails have explicit states (verified public / public unverified / inferred / user confirmed). Only verified or user-confirmed addresses can be sent to. |
| **Free-first, local-first** | SQLite on disk, no Docker, no paid service required. Search and email-finder providers are optional plug-ins. |
| **Respect other sites** | robots.txt is honoured, the User-Agent is honest, there's a block-list of restricted sites (LinkedIn, Naukri, Indeed, Glassdoor…), and an SSRF guard. |
| **Graceful degradation** | Each discovery source fails independently and partial results are kept. Every contact without an email gets a note explaining why. |

---

## 4. Architecture

### 4.1 Stack
| Layer | Technology | Why |
|---|---|---|
| Frontend | React 19, Vite, Tailwind CSS v4, React Router, Axios, lucide-react | Fast dev server; utility CSS for a clean SaaS look; no heavy state library needed for a single-user app |
| Backend | Node.js 22, Express 5 (ESM JavaScript) | Express 5 forwards async errors to the error handler automatically |
| Database | SQLite via better-sqlite3 + Knex migrations | Zero-setup, single file, transactional; Knex gives migrations and a query builder |
| Validation | Zod | One schema language for request validation *and* AI-output validation |
| AI | Gemini (REST) behind a provider interface | Free tier available; the interface allows swapping providers |
| Logging | pino with redaction | Structured logs that never contain tokens or email addresses |
| Tests | Vitest + supertest | One runner for server and client; API tests against an in-memory DB |

### 4.2 Layers (backend)
```
HTTP request
  → middleware: hostGuard → helmet → cors → access log → rate limit → json → csrfGuard
  → route (Zod-validates params/query/body into req.valid)
  → service (business rules, orchestration, AI calls, external APIs)
  → repository (all SQL via Knex — nothing else touches the DB)
  → SQLite
```
**Why this split:**
- Routes stay thin and declarative.
- Services are testable and reusable across routes. For example, the campaign service reuses the outreach, follow-up and Gmail services.
- Repositories keep SQL in one place.

### 4.3 Repository layout
```
job-search-agent/
├─ package.json            npm workspaces: server, client; root scripts (dev, test, build, migrate)
├─ .npmrc                  ignore-scripts=true (better-sqlite3 uses prebuilt binaries — see §14)
├─ .env.example            every configuration variable, documented
├─ docs/                   PROJECT_GUIDE.md (this file), SETUP.md, GMAIL_SETUP.md
├─ server/
│  ├─ src/
│  │  ├─ index.js          starts Express after running migrations
│  │  ├─ app.js            middleware stack, routes, static client in production
│  │  ├─ config/           env.js (Zod-validated env), logger.js (pino + redaction)
│  │  ├─ db/               connection.js, knexfile.js, enums.js, migrate.js, migrations/
│  │  ├─ middleware/       localOnly.js (host + CSRF guards), validate.js, errorHandler.js
│  │  ├─ routes/           one router per module
│  │  ├─ schemas/          Zod schemas (jobs, contacts, profile, common helpers)
│  │  ├─ services/         profile, jobs, companies, contacts, discovery, outreach,
│  │  │                    gmail, followups, campaigns, applications, dashboard, settings
│  │  ├─ repositories/     one per aggregate
│  │  ├─ ai/               provider interface, providers (gemini, mock), prompts/
│  │  ├─ integrations/     ats/ (greenhouse, lever, ashby), search/, emailProviders/, github.js, google.js
│  │  └─ utils/            http.js (safe fetch), crypto.js, normalize.js, errors.js
│  └─ test/                API + unit tests (in-memory SQLite, fake network)
└─ client/
   └─ src/
      ├─ api/              one module per backend area (axios instance sets the CSRF header)
      ├─ components/       layout/ (sidebar, header), ui/ (Button, Card, Badge…), shared/ (forms, modals)
      ├─ context/          Theme, Toast
      ├─ hooks/            useAsync, useDebounced, useClipboard
      ├─ lib/              constants (enums/labels), format, cn
      └─ pages/            Dashboard, Jobs, AddJob, JobDetail, Discover, Contacts, Companies,
                           Outreach, Composer, Campaign, Follow-ups, Applications, Profile, Settings
```

---

## 5. Data model

SQLite tables, created by nine Knex migrations in `server/src/db/migrations/`. Enum values live in `server/src/db/enums.js`, which is the single source of truth for migrations, Zod schemas and the UI.

### 5.1 Tables at a glance
| Table | Purpose | Key constraints |
|---|---|---|
| `profile` (one row) | Your basics: name, headline, summary, links, preferences | — |
| `profile_skills`, `profile_experiences`, `profile_projects`, `profile_education`, `profile_achievements` | Structured profile sections | case-insensitive unique skill names |
| `resume_files` | Uploaded resumes + extracted text | one `is_active` |
| `companies` | One row per company | unique `normalized_name`, unique `domain`; `domain_source` records how the domain was found |
| `jobs` | Job records with all extracted fields, `original_description`, `field_meta` | unique `job_url_normalized` |
| `applications` | One per job: status, applied date, notes | unique `job_id` |
| `application_status_history`, `interviews` | Status timeline and interview dates | — |
| `contacts` | People at companies: role level, LinkedIn, email + `email_status`, review status, confidence, `email_search_note` | unique (company, LinkedIn URL), unique (company, email) |
| `contact_sources` | Evidence for each contact: source type, URL, snippet, fields supported | — |
| `job_contacts` | Contact ↔ job link with relevance score, confidence and reason | unique (job, contact) |
| `outreach` | One message thread per (job, contact, channel) | **unique (job, contact, channel)** — prevents duplicate outreach |
| `outreach_versions`, `message_claims` | Every draft/edit version and its fact-check results | — |
| `outreach_events` | Audit trail: generated, edited, approved, sent, replied… | — |
| `followups` | Follow-ups per thread (`kind`: followup or referral), due date, status, dismissed flags | unique (outreach, sequence) |
| `email_messages` | Every Gmail send attempt: status, Gmail message/thread ids | **unique `idempotency_key`** — prevents double sends |
| `campaigns`, `campaign_contacts`, `campaign_events` | Per-job campaign, per-contact state machine, state history | unique (campaign, contact) |
| `user_settings` | Key/value preferences | — |
| `oauth_tokens`, `oauth_states` | Encrypted Google refresh token; single-use OAuth state + PKCE verifier | — |
| `ai_requests`, `audit_log` | AI usage (purpose, tokens, latency — never content); general audit | — |

### 5.2 Design choices
- **Normalised and relational:**
  - One company has many jobs and many contacts.
  - A contact can be linked to many jobs through `job_contacts`, with a relevance score *per job*.
  - Outreach belongs to exactly one job + contact + channel.
- **JSON columns only for genuinely list-shaped data:** skills, bullets, responsibilities, `field_meta`.
- **Enums as CHECK constraints** on early tables. Newer columns (`role_level`, `email_status`) are plain strings validated in code. SQLite can't alter a CHECK constraint without rebuilding the table, and rebuilding a parent table with foreign keys risks cascading deletes. Newer migrations avoid that entirely.
- **Down-migrations use native `ALTER TABLE … DROP COLUMN`.** This is for the same foreign-key reason.
- **Connection pool of 1.** SQLite serialises writes anyway, and a single connection makes in-memory test databases work. Consequence: never call `getDb()` inside a `db.transaction` callback; pass `trx` through, or the transaction deadlocks.

---

## 6. Module by module: what, how, why

### 6.1 Profile & resume
**What:** your professional profile is the *only* source of truth for anything outreach says about you.

**How** (`services/profile/`):
1. **Upload (PDF/DOCX/TXT, ≤ 4 MB).** The file type is detected from magic bytes, not the extension. Text is extracted locally with `unpdf` / `mammoth`, and the file is stored under a random UUID name.
2. **"Extract to profile"** (optional, AI):
   - Emails and phone numbers are pulled out with local regexes first, then **redacted** before the text goes to Gemini.
   - Gemini returns a structured proposal, which is cleaned (invalid URLs dropped, items missing required fields dropped).
   - Nothing is saved until you review it item by item in a modal and import (merge or replace).
3. **Editing:** every section has generic CRUD driven by one registry (`PROFILE_SECTIONS` in `schemas/profile.js`).

**Why:**
- Messages are only as truthful as their inputs. Keeping the profile structured lets the AI cite exact facts and lets the guardrail verify them.
- Redacting contact details minimises what leaves your machine.

### 6.2 Job intelligence (adding a job)
**What:** URL → fully populated job record. A manual fallback (company + role + pasted JD) runs the same pipeline.

**How** (`services/jobs/extractionPipeline.js`), in two phases.

*Phase 1: gather the raw posting:*
1. **Restricted sites** (LinkedIn, Naukri, Indeed, Glassdoor, Wellfound, Instahyre) are never fetched. You must paste the description.
2. **ATS APIs:** Greenhouse (`boards-api.greenhouse.io`), Lever (`api.lever.co`) and Ashby (`api.ashbyhq.com`) public job-board endpoints return clean structured data. If an ATS doesn't return the company name, the hosted posting page's `og:site_name` / `<title>` is read.
3. **Otherwise the page is fetched** through `utils/http.js#fetchPage`: robots.txt check, SSRF guard, honest User-Agent, 3 MB cap.
4. **JSON-LD `JobPosting`** structured data is parsed if present (title, organisation, location, salary, education, responsibilities…).
5. **Otherwise HTML extraction with Cheerio:** the main content block, the `<h1>`, and the page title parsed by `parsePageTitle`, which understands "X at Acme", "Acme - X", "X | Acme Careers" and "Job Application for X at Acme".

*Phase 2: fill fields, highest trust first.* Each field is set by the first source that has it:

| Order | Source | Status / confidence |
|---|---|---|
| 0 | What you typed (manual mode company/role) | explicit · 1.0 |
| 1 | Structured data (ATS / JSON-LD) | explicit · 0.95 (HTML title 0.7) |
| 2 | Deterministic rules on the JD text: section parser (Responsibilities / Requirements / Nice to have / Benefits / Education headings), salary parser (₹/$/€, LPA, k, ranges, per year/month/hour), experience ("3-5 years"), work mode, employment type, location, apply URL, skill keyword list | explicit · 0.85 |
| 3 | Gemini, **grounded**: factual fields need a verbatim quote or value present in the JD; list items need ≥ 60% word overlap with the JD; skills must appear literally | explicit · 0.8 |
| 4 | Classifications (seniority, job category) from AI or rules | inferred · 0.6 / 0.55 |
| — | Nothing found | not_found · 0 |

Every field's result goes into `field_meta` and is shown as a badge (*In JD 85%*, *Inferred*, *Not found*, *Edited*). The original text is kept in `original_description`, so editing the description never loses the source.

**Why:**
- Structured sources are the most reliable, so they win.
- Rules come before AI because they're free, fast and verbatim.
- AI fills the gaps, but anything it says must be supported by the text. Salary, experience and location are the most damaging fields to hallucinate, so they get the strictest checks.

### 6.3 Companies and domain resolution
**What:** each company exists once. It's matched by domain, then by a normalised name ("Acme Technologies Pvt Ltd" = "ACME Technologies"), and ATS and job-board domains are never used as a company domain.

**How** (`services/companies/domainResolver.js`): the company's own domain is critical (see §6.5), so it's resolved automatically, in this order:
1. **The job URL's root domain**, if it isn't an ATS or job board *and* its name matches the company (`careers.acme.com` → `acme.com`).
2. **Domains mentioned in the JD** (emails and links) that match the company name.
3. **A web search** for `"<Company>" official website` (only at discovery time, when a search provider is configured).

The result is saved with `domain_source` (url, jd, search, provided, user).

**Why:** this fixed the main cause of missing emails. Jobs created from pasted text had no domain, so email search silently stopped.

### 6.4 Contact discovery
**What:** find relevant people at the company, with traceable sources.

**Who is targeted** (`services/contacts/roles.js#classifyLevel`):
- **Priority 1:** engineering manager, hiring manager, tech/team/engineering lead (staff and principal count as leads).
- **Priority 2:** senior engineer, SDE II / Engineer II, backend/frontend/full-stack engineers, engineering director, technical recruiter.
- **Priority 3:** SDE I, associate and junior engineers, talent acquisition.
- **Excluded by default:** CEO, CTO, founders, managing directors, other C-level, HR, sales and marketing. You can opt back in per run. These people are easy to find but rarely the right first contact.

**Sources** (each is a plugin in `services/discovery/sources/`):

| Source | How it works | Safety |
|---|---|---|
| `job_posting` | People and emails explicitly named in the JD. AI names are kept only if they appear verbatim. Hiring mailboxes become a "hiring inbox" contact. | Verbatim grounding |
| `linkedin_search` | Runs 12+ query variations through a search API, e.g. `site:linkedin.com/in "Engineering Manager" "Acme"`. Parses the **search result title and snippet only**: name, designation, location. Requires current association with the company and rejects "former / ex- / previously". | linkedin.com is never requested |
| `team_page` | `/team`, `/about`, `/people`, `/leadership`… on the company site. JSON-LD `Person` + grounded AI. A LinkedIn link is attached only when it's in the same "card" as the person (and no other name is in that card). | robots.txt-aware |
| `blog` | Engineering blog indexes (`/engineering`, `engineering.<domain>`, `/blog`…) → article pages → JSON-LD / meta / `rel=author` authors with titles | robots.txt-aware |
| `github` | Company org (saved, or found by search and accepted only if the org's website matches the company domain) → public members + contributors to recent repos whose profile names the company. Users without a full name are skipped. Only the email they chose to make public is used. | Official API |
| `web_search` | Conference/talk/publication pages from search results; names must appear next to the company name on the page | Grounded |
| `email_search` | See §6.5 | — |

**Orchestration** (`services/discovery/discoveryService.js`):
1. Resolve the company domain.
2. Run the selected sources. People sources run first and `email_search` last, so it can look up the people just found.
3. Upsert candidates in a transaction. Executives are dropped unless opted in.
4. Link each contact to the job and score it.
5. Optionally run an email-finder provider lookup.
6. Optionally re-rank with AI.
7. Write a "why no email" note for every contact still without one.

The response includes per-source status (`ok`, `partial`, `error`, `unavailable`), counts and notes.

**Deduplication and merging** (`contactService.upsertDiscovered`):
- Match by LinkedIn URL, normalised email or GitHub username, then by normalised name within the company.
- A merge **only fills blank fields** and may **upgrade** an email's status. It never replaces a different existing email and never overwrites anything you entered or confirmed.
- A new source row is added each time a contact is seen in a new place.

**Why:** pluggable sources make it easy to add more. Independent failure means one broken provider never blanks the whole run. Strict association checks avoid contacting people who left the company.

### 6.5 Email discovery
**What:** find publicly *published* professional emails, without relying on LinkedIn or on paid providers.

**How** (`sources/emailSearch.js`, `emailFinder.js`, `email.js`):
1. **Company directory pages** are read directly (`/team`, `/about`, `/people`, `/contact`, `/leadership`, `/speakers`, `/authors`, `/engineering`, `/press`). This works even with no search provider.
2. **Web search**, if configured:
   - Per person (top contacts without an email): `"Name" "@domain"`, `"Name" "Company" email`, `"Name" "Company" speaker OR author`.
   - Company-wide: role queries (`"@domain" "Company" "engineering manager"`…), `site:domain "@domain"`, speaker/author/talk, github/paper/arxiv, careers/recruiting.
   - Limits: `EMAIL_SEARCH_MAX_QUERIES` (default 16) and `EMAIL_SEARCH_MAX_CONTACTS` (default 12).
3. **Reading content:** Tavily returns page text with the results. For other providers, up to 8 promising pages are fetched (robots.txt-aware).
4. **Filtering:**
   - Only addresses on the company's domain are kept.
   - Generic addresses (info@, support@, sales@, privacy@…) are dropped.
   - Other domains are counted and ignored.
5. **Attribution, never generation:** an address belongs to a person only if its local part matches their name (first.last, flast, firstlast, first, last.first…) or it appears right next to their name. A capitalised name immediately before an unknown address is accepted only if it matches the address. A designation next to the name ("Ana Gomez, Engineering Manager") is captured when it reads as a role.
6. **Status:**
   - **Verified public:** published on the company's own domain, *and* the address is on the company domain.
   - **Public, unverified:** found on a third-party page or a personal profile.
   - **Inferred:** a pattern guess from an email-finder provider. Never sendable.
   - **User confirmed:** you typed or confirmed it.
7. **Diagnostics:** each run reports domain, pages scanned, queries run, documents read, mentions found and usable addresses, plus counts of unattributed and foreign addresses. Each contact gets a note such as *"Checked 3 company pages and web searches for their name with @acme.com; no published address"*.

**Optional email-finder providers** (`integrations/emailProviders/`): Hunter.io and Tomba.io, tried in order, best result kept. Their results map onto the same statuses: public sources plus "valid" → verified; public sources only → unverified; no sources → inferred.

**Why:** most companies don't publish individual emails. Being honest about that, and only using what *is* published, protects your sender reputation and avoids messaging the wrong person. Guessed addresses can bounce, reach someone else, or look like spam.

### 6.6 Contact verification, ranking and eligibility
- **Two separate verification ideas:**
  - `verification_status` says how the *person's details* were obtained: verified public, user provided, inferred, none.
  - `email_status` says how far the *email* can be trusted (see §6.5).
- **Review status:** discovered contacts start as *pending*. You approve or reject them.
- **Email eligibility** (`contactService.emailEligibility`): an email can be sent only if the email exists, `email_status` is `verified_public` or `user_confirmed`, and the contact is approved. The UI shows the blocking reason otherwise.
- **Ranking** (`services/contacts/ranking.js`): a transparent rule score built from:
  - role priority base (P1 0.8, P2 0.6, P3 0.45);
  - team/department match;
  - skill mentions;
  - hiring responsibility;
  - seniority fit (leads for senior roles, peers for entry roles);
  - a technical-recruiter bonus;
  - then scaled by source reliability.

  Optionally, Gemini re-ranks the top 20 using only public details. The final score is 60% rule and 40% AI, and the reason text combines both.

**Why:** a readable reason ("Engineering manager — likely owns hiring; same area as the role (payments)") lets you judge the ranking instead of trusting a black box.

### 6.7 AI outreach generator and the fact-check guardrail
**What:** drafts for six message types:
- cold email;
- referral request;
- recruiter outreach;
- hiring-manager message;
- LinkedIn connection note;
- LinkedIn follow-up.

Follow-ups and referral messages are drafted in their own flows. You can choose the tone (professional, friendly, concise, enthusiastic), regenerate with instructions, edit, restore old versions and approve.

**How** (`ai/prompts/outreach.js`, `services/outreach/`):
1. **Numbered facts.** `buildFacts` produces three lists:
   - **P** (your profile: roles, bullets, projects, skills, education, achievements);
   - **J** (job: company, role, team, skills, experience, URL, description excerpt);
   - **C** (recipient: name, company, title, department).
2. **The prompt** tells the model to use only those facts, never imply a prior relationship, avoid AI clichés, respect the length limit (LinkedIn notes are capped at your configured 200/300 characters), and list every claim with the fact id it came from.
3. **The guardrail** (`guardrail.js`) runs on **every version**, including your own edits. It flags:
   - phrases implying a relationship ("as we discussed", "loved your talk", "mutual friend");
   - numbers that don't appear in your profile or the job;
   - technologies not in your profile ("make sure you don't claim experience with it");
   - capitalised names (companies, schools, people) found in no fact;
   - AI claims citing a fact id that doesn't exist.
4. **Approval is blocked** while any flag is unresolved. You either edit the text or click "This is true", which is recorded in the audit trail.
5. **Non-blocking style warnings:** clichés, em dashes, length, missing subject.
6. **Duplicate prevention:**
   - only one outreach per job + contact + channel (enforced by the database);
   - a warning when you've already contacted the person about another job;
   - campaigns won't auto-draft a second email to someone already emailed.

**Why:** an outreach message that overstates your experience or invents familiarity does more harm than no message. The guardrail turns "please don't hallucinate" into a mechanical check.

### 6.8 Gmail integration
**What:** send approved emails from your own Gmail account.

**How** (`integrations/google.js`, `services/gmail/`):
- **OAuth 2.0 with PKCE.**
  - Scopes are minimal: `openid email gmail.send`. The app can't read your inbox.
  - The state and code verifier are encrypted at rest, expire after 10 minutes and can be used once.
  - The refresh token is encrypted with **AES-256-GCM** (`TOKEN_ENCRYPTION_KEY`).
  - Access tokens live only in memory and never reach the browser.
- **One send path** (`sendTrackedEmail`):
  1. Re-check the recipient's eligibility.
  2. In one database transaction, check the **daily limit** (default 10; counts sent + in-flight emails today, local time) and reserve a **unique idempotency key**.
  3. Call the Gmail API.
  4. On success, record the Gmail message and thread ids.
  5. On a definite failure, release the key so you can retry.
  6. On an **unknown outcome** (connection dropped), the row stays "sending" and is **never retried automatically**. You check Gmail's Sent folder and resolve it.
- **Explicit approval:** every send requires an approved message *and* a request that names the exact recipient (`confirm_to` / `confirm_recipients`). The UI shows recipient, subject and full body before you click Send.
- **Follow-up emails** go as replies in the same Gmail thread.

**Why:** the worst failures in an email tool are sending twice, sending to the wrong person, and sending without consent. Each of these is blocked by a specific mechanism above.

### 6.9 LinkedIn manual assist
**What:** help with LinkedIn without automating it.

**How:**
1. The app drafts the note.
2. **Copy** puts it on your clipboard, and **Open profile** opens the person's public profile in a new tab.
3. You click Connect → Add a note → paste → Send on LinkedIn.
4. Back in the app, you click **I sent it**.
5. Later you click **They accepted**, which drafts a referral request. You send it from LinkedIn messaging and confirm.

**Why it's manual:**
- LinkedIn's terms prohibit scraping and automated activity, and accounts get restricted for it.
- The supported APIs for messaging and invitations aren't available to personal apps.
- So the app never logs in to LinkedIn, never uses cookies, session tokens, Playwright or Selenium against LinkedIn, and never claims a LinkedIn action happened unless you confirm it.
- Discovery uses only search-engine results about public profiles.

### 6.10 Follow-ups
**What:** reminders and drafts for following up, never sent automatically.

**How** (`services/followups/followupService.js`):
- **Scheduling:**
  - An email send schedules follow-up #1 after `followup_interval_days` (default 5).
  - LinkedIn messages schedule follow-ups too. Connection notes don't, because you can't message someone who hasn't accepted.
- **No stacking:** a thread has at most one open follow-up at a time, and at most `max_followups` in total (default 2).
- **Drafting:** a follow-up draft uses the *most recent message actually sent* in the thread as context and runs through the same guardrail. Referral follow-ups (`kind = referral`) use a referral prompt.
- **Actions:** approve, send (email, in-thread), mark sent (LinkedIn), complete, skip with a reason, or reschedule.
- **Stopping:** a reply, "not interested" or close skips all open follow-ups.

**Page:** Follow-ups has *Due now*, *Upcoming* and *Done* tabs, plus an editor modal.

### 6.11 Outreach campaigns and the state machine
**What:** one place per job to run the whole sequence for many contacts.

**Dashboard stats:** contacts discovered, LinkedIn profiles, verified emails, connections pending, connections accepted, referrals to send, emails sent, replies, follow-ups due.

**Start Outreach Campaign** (`services/campaigns/campaignService.js`):
1. **Validate:** the job has a description, AI consent is on, your profile isn't empty, and the selected contacts are approved and not excluded.
2. **Draft:** a LinkedIn connection note for each contact with a profile URL, and an email (type chosen by role) for each contact with a sendable address. Existing drafts are reused, and someone already emailed about another job isn't emailed again automatically.
3. **Approve clean drafts** in bulk. Flagged ones stay drafts until fixed.
4. **Review & start:** a modal lists every email exactly as it will be sent. Only the ticked ones are sent, through the guarded Gmail path, and the run stops at the daily limit. LinkedIn notes become next actions for you.
5. **Work the checklist** using the per-contact buttons.

**State machine** (`stateMachine.js`):
```
discovered → draft_ready → connection_pending → connected → referral_pending → referral_sent
                 │                 │                │                              │
                 └──────────► email_sent ◄──────────┴──────────────────────────────┘
any active state → replied | not_interested | closed      (replied → closed; not_interested → closed)
```
- **Follow-up due** is an *effective* state: computed when an open follow-up is due, or a connection-acceptance check is overdue.
- **Transitions are validated.** An illegal action returns `409 INVALID_TRANSITION`.
- **Every transition is logged** in `campaign_events` with its timestamp and note.
- **Sync:** actions taken elsewhere (the composer, the Follow-ups page, Gmail sends) are picked up whenever the campaign is viewed. For example, a reply recorded in the composer moves the contact to *Replied*.

**What the app does versus what you do** is shown on every contact card:
- *"LinkedIn · you send it"*
- *"Email · sent by the app after your approval"*

### 6.12 Applications tracker
**What:** each saved job automatically gets an application record (Saved). It moves through Applied, Recruiter Contacted, Interviewing, Offer, Rejected and Withdrawn.

**How:**
- Status changes are kept in a history table.
- Moving to *Applied* sets the applied date.
- Interviews can be added with date, round and notes.

**Why separate from outreach:** applying and networking are different timelines. You might apply without outreach, or network before applying.

### 6.13 Dashboard
- **KPI tiles:** jobs, applications, submitted applications, recruiters contacted, contacts, emails sent, LinkedIn messages, replies, interviews, offers, follow-ups due.
- **Charts:** an application pipeline bar chart and an outreach funnel (drafted → approved → sent → replied, with reply rate).
- **Lists:** follow-ups due soon and upcoming interviews.
- **Filters:** company, title search, application status, outreach status, channel, date range.

### 6.14 Settings
| Setting | Default |
|---|---|
| Daily email limit | 10 |
| Follow-up interval | 5 days |
| Max follow-ups per thread | 2 |
| LinkedIn invitation-note limit | 200 (300 for Premium) |
| Default tone | professional |
| Email signature | — |
| AI data consent | off |

The page also shows Gmail connection status, and whether the AI, search, GitHub and email-finder integrations are configured. Secrets are never displayed.

---

## 7. The AI layer

- **Provider interface** (`ai/index.js`): `{ name, model, configured, generate({system, prompt, json, temperature}) }`.
  - `gemini` calls the REST `generateContent` endpoint. The key goes in a header, never in the URL.
  - `mock` exists **only for automated tests** and returns queued responses.
- **`generateStructured`:** asks for JSON, validates it with Zod, retries once on malformed output, and logs only purpose, tokens and latency to `ai_requests`, never prompt content.
- **Prompts** (`ai/prompts/`): resume extraction, job parsing (v2), people extraction, outreach, contact relevance. Each states what must *not* be invented.
- **Consent:** AI features that send *your* profile data (resume extraction, message generation) require the Settings consent toggle. Job parsing and contact ranking send only job text and public professional details.
- **Privacy note:** on Google AI Studio's free tier, Google may use prompts to improve its products, and human reviewers may read them. The paid tier excludes this. The notice is shown beside the consent toggle.
- **Without AI:** the app still works. JD extraction falls back to structured data and rules, discovery skips AI-only steps, and you write messages yourself.

---

## 8. External services

All are optional except where noted, and none is paid by default.

| Service | Used for | Required? |
|---|---|---|
| Gemini API | JD structuring, resume extraction, message drafting, people extraction, relevance | Optional (strongly recommended) |
| Gmail API + Google OAuth | Sending approved emails | Only for email sending |
| Search API: Tavily, Serper, Brave or Google CSE | LinkedIn-profile discovery, web/email search, domain resolution | Optional (recommended: Tavily) |
| GitHub REST API | Org members and contributors | Free; a token raises the rate limit |
| Greenhouse / Lever / Ashby public APIs | Job extraction | Free, no key |
| Hunter.io / Tomba.io | Extra email lookups | Optional |

**Network hygiene** (`utils/http.js`):
- Every outbound request goes through a public-URL check that rejects private and loopback IPs (SSRF guard).
- Page fetches honour robots.txt.
- Requests have timeouts and size caps, and JSON APIs get one retry on 429/5xx.
- Search queries are spaced and capped per run.

---

## 9. Security model

| Threat | Mitigation |
|---|---|
| Remote access | API binds to `127.0.0.1` |
| DNS rebinding (malicious site resolving to localhost) | `hostGuard` rejects non-localhost `Host` headers |
| CSRF from other sites | Every write must carry `X-Requested-With: job-agent` (custom headers trigger a CORS preflight, which is rejected); strict CORS allowlist |
| XSS / clickjacking | Helmet with CSP; React escaping; inline scripts avoided (theme script is a file) |
| Token theft | Refresh token AES-256-GCM encrypted; access token in memory only; OAuth state single-use with PKCE |
| Log leaks | pino redaction of tokens, cookies and emails; access log records only method/path/status/time |
| Abuse of the app as a proxy | SSRF guard on all URL fetching |
| Bad input | Zod on every route; file uploads type-checked by magic bytes, size-capped, stored under random names |
| Runaway costs/quotas | General rate limit plus a stricter limit on AI and fetch endpoints; per-run search and email caps |
| Unwanted sends | Approval + per-recipient confirmation + eligibility re-check + daily limit + idempotency key |

---

## 10. Frontend

- **Routing** (`client/src/App.jsx`):
  - `/` dashboard
  - `/jobs`, `/jobs/new`, `/jobs/:id`, `/jobs/:id/discover`, `/jobs/:id/campaign`
  - `/companies(/:id)`, `/contacts(/:id)`
  - `/outreach`, `/outreach/:id` (composer)
  - `/followups`, `/applications`, `/profile`, `/settings`
- **Data fetching:**
  - An axios instance (`api/client.js`) adds the CSRF header and normalises errors to `{status, code, message, details}`.
  - `useAsync` handles loading and error state; `AsyncBoundary` renders loading, error and content consistently.
- **Components:**
  - UI primitives: Button, Card, Badge, Field, EmptyState, Spinner.
  - A config-driven `FormFields` component (text, textarea, select, tags, lines, number) used across the profile, job and contact forms.
  - Modal, toast context, and theme context (light/dark).
- **Design:** a Linear/Attio-style layout with a sidebar, cards and tables, responsive down to phone width. Charts are CSS bars rendered as accessible tables.

---

## 11. API reference

All routes are under `/api`, return JSON, and require `X-Requested-With: job-agent` on writes.

| Area | Endpoints |
|---|---|
| System | `GET /health`, `GET /integrations/status`, `GET/PATCH /settings`, `GET /dashboard/summary?filters` |
| Profile | `GET /profile`, `PATCH /profile/basics`, `GET/POST /profile/:section`, `PATCH/DELETE /profile/:section/:id`, `POST /profile/import`, `GET/POST /profile/resumes`, `GET /profile/resumes/:id(/file)`, `POST /profile/resumes/:id/activate\|extract`, `DELETE /profile/resumes/:id` |
| Jobs | `POST /jobs/fetch-description`, `POST /jobs/extract`, `GET/POST /jobs`, `GET/PATCH/DELETE /jobs/:id`, `GET /jobs/:id/application` |
| Discovery | `GET /discovery/sources`, `POST /jobs/:id/discover`, `GET/POST /jobs/:id/contacts`, `DELETE /jobs/:id/contacts/:contactId` |
| Companies | `GET /companies`, `GET/PATCH /companies/:id` |
| Contacts | `GET/POST /contacts`, `GET/PATCH/DELETE /contacts/:id`, `POST /contacts/:id/review` |
| Outreach | `GET /outreach`, `POST /outreach/generate`, `GET/DELETE /outreach/:id`, `POST /outreach/:id/regenerate\|approve\|send\|status\|followups`, `PUT /outreach/:id/content`, `POST /outreach/:id/versions/:vid/restore`, `POST /outreach/:id/claims/:cid/dismiss`, `POST /outreach/:id/emails/resolve` |
| Follow-ups | `GET /followups`, `GET/PATCH /followups/:id`, `POST /followups/:id/generate\|approve\|send\|mark`, `POST /followups/:id/flags/dismiss` |
| Campaigns | `GET /jobs/:id/campaign`, `POST /jobs/:id/campaign/prepare\|approve-drafts\|start`, `POST /campaign-contacts/:id/action\|send-email` |
| Gmail | `GET /gmail/status`, `POST /gmail/oauth/start`, `GET /gmail/oauth/callback`, `POST /gmail/disconnect` |
| Applications | `GET /applications`, `GET/PATCH /applications/:id`, `POST /applications/:id/interviews`, `PATCH/DELETE /interviews/:id` |

**Error shape:** `{ "error": { "code": "...", "message": "...", "details": ... } }`. Common codes: `VALIDATION_ERROR`, `DUPLICATE`, `DUPLICATE_JOB`, `DUPLICATE_CONTACT`, `DUPLICATE_OUTREACH`, `PASTE_REQUIRED`, `ROBOTS_DISALLOWED`, `AI_CONSENT_REQUIRED`, `UNSUPPORTED_CLAIMS`, `CONTACT_NOT_ELIGIBLE`, `DAILY_LIMIT_REACHED`, `ALREADY_SENT`, `SEND_IN_PROGRESS`, `INVALID_TRANSITION`, `GMAIL_NOT_CONNECTED`.

---

## 12. Testing

- `npm test` runs **107 server tests** and **6 client tests**.
- **Server tests** use an in-memory SQLite database that's migrated fresh for every test. They use the mock AI provider, a fake network (`__setHttpTestDoubles`), fake Google (`__setGoogleFetch`) and a search-configured override (`__setSearchConfigured`). They never touch the internet or send email.
- **Coverage includes:**
  - JD extraction across formats and missing fields;
  - grounding of AI output;
  - ATS, JSON-LD and page-title parsing;
  - domain resolution;
  - every discovery source;
  - executive exclusion;
  - dedupe and no-downgrade merging;
  - email statuses and eligibility;
  - search failures and partial results;
  - the guardrail;
  - OAuth (PKCE/state);
  - Gmail send safety (limit, idempotency, unknown outcomes);
  - follow-ups;
  - campaign state transitions;
  - the dashboard.
- **Client tests** cover formatting, constants and form-value conversion.
- **Not covered by automated tests:** live calls to Gemini, Google, search providers, Hunter or Tomba. Verify these on first real use with your keys.

---

## 13. Configuration reference

`.env.example` documents every variable. The important ones:

| Variable | Purpose |
|---|---|
| `TOKEN_ENCRYPTION_KEY` | 64 hex chars; encrypts the Gmail refresh token |
| `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-flash-latest`) | AI |
| `SEARCH_PROVIDER` (`none\|tavily\|serper\|brave`) + key(s) | Web search |
| `SEARCH_MAX_QUERIES` (12), `EMAIL_SEARCH_MAX_QUERIES` (16), `EMAIL_SEARCH_MAX_CONTACTS` (12) | Per-run limits |
| `GITHUB_TOKEN` | Higher GitHub rate limit |
| `HUNTER_API_KEY`, `TOMBA_API_KEY` + `TOMBA_API_SECRET` | Optional email finders |
| `TOMBA_VERIFICATION` (`off`) | `on` only if your Tomba plan includes verifications |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Gmail OAuth |
| `HOST`, `PORT`, `CLIENT_ORIGIN` | Binding and CORS (`CLIENT_ORIGIN=http://localhost:4000` when using `npm start`) |

The server validates all of these at startup and names any invalid value.

---

## 14. Running the project

```bash
npm install          # or: npm ci
cp .env.example .env # Windows: Copy-Item .env.example .env
npm run dev          # API 127.0.0.1:4000 + UI http://localhost:5173
```
- **Single process:** `npm run build && npm start`, then open http://localhost:4000.
- **Data:** everything lives in `server/data/app.db` (SQLite) and `server/data/uploads/`. Back up by copying `server/data` while the server is stopped.
- **Windows note:** the repo's `.npmrc` sets `ignore-scripts=true`.
  - `npm ci` reads package metadata from the lockfile, which doesn't record better-sqlite3's `"gypfile": false`, so npm would otherwise try to compile it with node-gyp. That needs Visual Studio.
  - With scripts ignored, better-sqlite3 loads its bundled prebuilt binary (`prebuilds/win32-x64.node`).
  - No other dependency needs an install script.

---

## 15. Known limitations and honest expectations

- **Emails:**
  - Most companies don't publish individual addresses. Expect many contacts to be LinkedIn-only unless you confirm an email yourself.
  - Emails found on third-party pages need your confirmation before they can be sent to.
- **LinkedIn:**
  - Every step is manual by design.
  - Free accounts get only a few personalised invitation notes per month.
  - Search snippets can be out of date, so verify a person still works at the company.
- **Without a search provider,** discovery relies on company-owned pages and GitHub, which rarely list engineers at large companies.
- **JavaScript-only career sites** may not expose their text. Paste the description instead.
- **Without Gemini,** loosely stated details (e.g. "Remote within India" as a location) may be left empty.
- **Google OAuth in "Testing" mode** expires refresh tokens after 7 days (see GMAIL_SETUP.md).
- **Free tiers of every external service change often.** Check current terms.

---

## 16. How to extend it

| To add… | Do this |
|---|---|
| An ATS | Create `integrations/ats/<name>.js` with `match(url)` and `fetchJob(params)`; register it in `integrations/ats/index.js` |
| A discovery source | Create `services/discovery/sources/<name>.js` exporting `{ type, label, needsSearch?, discover({job, company, options}) → {candidates, notes, partial?, emailNotes?} }`; register it in `sources/index.js` and add the key to `DISCOVERY_SOURCE_KEYS` in `schemas/contacts.js` |
| A search provider | Add a function to `PROVIDERS` in `integrations/search/index.js` returning `[{title, url, snippet, content?}]`; add its env vars in `config/env.js#searchConfigured` |
| An email-finder provider | Create `integrations/emailProviders/<name>.js` (`name`, `label`, `configured()`, `findEmail({domain, fullName})`) and add it to `EMAIL_PROVIDERS` |
| An AI provider | Implement the provider interface in `ai/providers/` and select it in `ai/index.js#getAiProvider` |
| A message type | Add it to `MESSAGE_SPECS` in `ai/prompts/outreach.js`, `MESSAGE_TYPES` in `db/enums.js`, and the client's `lib/constants.js` |
| A campaign state | Update `STATES` / `TRANSITIONS` in `services/campaigns/stateMachine.js`, the actions in `campaignService.action`, and the labels in `CampaignPage.jsx` |
| A database change | Add a new migration in `server/src/db/migrations/` (timestamped filename). Prefer adding columns; use raw `DROP COLUMN` in `down` |

Always add tests in `server/test/` using the existing fakes. Never add code that guesses emails, automates LinkedIn, or sends mail outside `sendTrackedEmail`.

---

## 17. Glossary

| Term | Meaning |
|---|---|
| **ATS** | Applicant Tracking System (Greenhouse, Lever, Ashby) |
| **JD** | Job description |
| **JSON-LD** | Structured data embedded in web pages; `JobPosting` and `Person` are schema.org types |
| **Grounding** | Accepting an AI-produced value only if the source text supports it |
| **Field meta** | Per-field extraction provenance: explicit / inferred / not_found, confidence, source |
| **Verified public email** | Published on the company's own site, on the company's domain |
| **User confirmed email** | An address you entered or confirmed yourself |
| **Inferred email** | A pattern guess (e.g. from an email-finder provider); never sendable |
| **Idempotency key** | A unique key per intended send; makes double-sending impossible |
| **PKCE** | Proof Key for Code Exchange, an OAuth hardening that ties the authorization code to this app instance |
| **SSRF** | Server-side request forgery; prevented by refusing private and loopback addresses |
| **Campaign contact state** | Where a person is in the outreach sequence for a job (see §6.11) |
| **Effective state** | A computed state (*Follow-up due*) shown on top of the stored state |
