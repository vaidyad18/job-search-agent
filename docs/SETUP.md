# Local setup guide (Windows 11, macOS, Linux)

## 1. Prerequisites
- **Node.js 22+.** On Windows, install it from nodejs.org.
  - **No C++ build tools or Visual Studio are needed.** `better-sqlite3` includes prebuilt binaries for Windows, macOS and Linux (x64 and arm64).
  - The repo's `.npmrc` sets `ignore-scripts=true`, so `npm ci` doesn't try to compile it with node-gyp.
- Git and VS Code.
- No Docker, no database server and no local LLM are required. The app uses about 150 MB of RAM.

## 2. Install
```powershell
git clone <your repo url>
```
```powershell
cd job-search-agent
```
```powershell
npm install
```
```powershell
Copy-Item .env.example .env
```

## 3. Configure `.env`

| Variable | Required? | Notes |
|---|---|---|
| `TOKEN_ENCRYPTION_KEY` | Needed for Gmail | 64 hex chars. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `GEMINI_API_KEY` | For AI features | Free key from https://aistudio.google.com/app/apikey (no card). The app works without it: you get keyword-based job parsing and write everything manually. |
| `GEMINI_MODEL` | Optional | Defaults to `gemini-flash-latest` (Google's alias for the current Flash model). Check free-tier limits for your project at https://aistudio.google.com/rate-limit. |
| `GITHUB_TOKEN` | Optional | A fine-grained token with **no permissions** is enough. It raises the GitHub API limit from 60 to 5,000 requests/hour. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | For Gmail sending | See [GMAIL_SETUP.md](GMAIL_SETUP.md) |
| `SEARCH_PROVIDER` + its key | For LinkedIn / web discovery | `tavily` (`TAVILY_API_KEY`), `serper` (`SERPER_API_KEY`), `brave` (`BRAVE_SEARCH_API_KEY`). Google Custom Search was removed in M7.1 (Google is ending its web search on 1 January 2027); an old `SEARCH_PROVIDER=google_cse` turns search off with a warning. Without one, discovery still uses the job posting, team pages, the engineering blog and GitHub. See "Search providers" below. |
| `SEARCH_MAX_QUERIES` | Optional | People-search queries per discovery run (default 12) |
| `EMAIL_SEARCH_MAX_QUERIES` / `EMAIL_SEARCH_MAX_CONTACTS` | Optional | Public email search per run (defaults 10 queries / 8 contacts) |
| `HUNTER_API_KEY`, `TOMBA_API_KEY` + `TOMBA_API_SECRET` | Optional | Email-finder and deliverability providers. Each also needs its own consent in **Settings → Paid providers**, and runs only when you click **Find email** or **Check deliverability** on a contact. Neither is required. See "Paid providers" below. |
| `HOST` / `PORT` | Optional | The API binds to `127.0.0.1:4000` by default. Keep it on localhost. |
| `CLIENT_ORIGIN` | Optional | `http://localhost:5173` for `npm run dev`. Set it to `http://localhost:4000` when using `npm start`. |

The server validates `.env` at startup and prints exactly which value is wrong.

## 4. Run

**Development** (hot reload, two processes):
```powershell
npm run dev
```
Then open http://localhost:5173.

**Single process** (lighter; serves the built UI from the API server):
```powershell
npm run build
```
```powershell
npm start
```
Then open http://localhost:4000. Set `CLIENT_ORIGIN=http://localhost:4000` so the Gmail sign-in redirects back to the right place.

## 5. First-time walkthrough
1. **Settings:** set your daily email limit and signature. Read the AI data notice and decide whether to allow sending profile data to Gemini.
2. **Profile & Resume:** upload your resume, click *Extract to profile*, review and import. Fill any gaps by hand.
3. **Jobs → Add job:** paste a job URL, or paste the description for LinkedIn, Naukri or Indeed. Review, then save.
4. **Job → Find contacts:** run discovery and/or add people you found yourself. Approve the ones you want to contact.
5. **Write message:** generate, edit, resolve any fact-check flags, approve.
6. **Send:** via Gmail (after connecting it in Settings), or copy the message and send it yourself on LinkedIn.
7. **Follow-ups** and **Applications:** track everything from there.

## 6. Search providers (contact discovery)
The app finds LinkedIn profiles by reading **search-engine results**, with queries like `site:linkedin.com/in "Engineering Manager" "Acme"`. It never opens linkedin.com, never logs in and automates nothing on LinkedIn.

Pick one provider. Free tiers change often, so check each pricing page before signing up. (Google Programmable Search was removed in M7.1; see section 3.)

| Provider | Free option (check current terms) | Notes |
|---|---|---|
| **Tavily** (tavily.com) | Monthly free credits | Recommended free-first option |
| **Serper** (serper.dev) | Free credits on sign-up | Google results |
| **Brave Search API** | Monthly credit; a card may be required | The old free plan has ended |

Queries are built from the job's **people targeting** (M7.4): the team, department, roles and locations found in the job description, which you can edit through `GET`/`PUT /api/jobs/:id/people/targeting`. The most specific queries run first, and the original role queries fill the rest of the allowance. With Tavily, a run makes about six plain-language searches (for example `Senior Software Engineer at Apna (apna.co)`), limited to public LinkedIn profiles, and reads the full indexed profile text at no extra credit cost. Each run makes at most `SEARCH_MAX_QUERIES` people queries plus `EMAIL_SEARCH_MAX_QUERIES` email queries. A query that fails or is rate-limited is reported, and the other sources still run.

**Who is added from LinkedIn results:** only people whose own work history shows a **current job with a start date at exactly the target company**. The headline, posts, liked posts and past jobs never count, and similar names ("Apna Mart" for "Apna") are different companies. Anyone unclear is left out, and the run notes count the reasons. Each person keeps the profile link and the matching job line. Search data can be out of date, so check the profile before writing. Serper and Brave return only short excerpts, so few people can be confirmed with them; Tavily is recommended.

**Tavily budget:** every Tavily query is counted against a monthly budget (default **900 credits**, leaving a margin under the 1,000 free credits). The budget is checked before each query. When it is used up, search is skipped with the note "Search skipped: the monthly Tavily budget is used up…", and the job posting, team pages, blog and GitHub sources still run. Nothing switches to another paid provider. Usage, remaining credits and the reset date (the 1st of the month, UTC) are under **Settings → Paid providers**, where the budget can be changed. Serper and Brave queries are counted too, with no limit unless you set one.

### Why emails used to be missing (fixed)
- Email, blog and GitHub discovery only work when the company's **website/domain** is known. Jobs created from pasted text had none, so email discovery silently stopped.
- The domain is now resolved automatically, in this order:
  1. The job URL (when it's the company's own site).
  2. Addresses or links mentioned in the JD.
  3. A web search for the official site.
- The resolved domain is shown on the Discover page. You can always set it on the company page.

### How emails are found (no paid provider needed)
0. **Company directory pages** (`/team`, `/about`, `/people`, `/contact`, `/leadership`, `/speakers`, `/authors`, …) are read directly. This works even without a search provider.
1. **Company-wide searches** (role, speaker/author, GitHub/publication, careers) such as `"@acme.com" "Acme" "engineering manager"`, `"@acme.com" careers`, `site:acme.com "@acme.com"`.
2. **Per-person searches** for the top contacts without an email (up to `EMAIL_SEARCH_MAX_CONTACTS`, default 12), such as `"Priya Rao" "@acme.com"`, `"Priya Rao" "Acme" email`, `"Priya Rao" "Acme" speaker OR author`.
3. **Reading the pages:** Tavily returns page text directly. With other providers, up to 8 promising pages are fetched, respecting robots.txt.
4. **Rules:**
   - Only addresses on the company's domain are kept.
   - Generic addresses (info@, support@ and similar) are ignored.
   - An address is attached to a person only if it matches their name (first.last, flast and so on) or appears right next to it.
   - Nothing is guessed or generated.
5. **Status:**
   - Published on the company's own site → **Verified public**.
   - Found elsewhere → **Public, unverified** (confirm it yourself to make it sendable).
   - Provider pattern guesses → **Inferred** (never sendable).
6. **Explanations:** every contact without an email gets a note saying what was searched.

### Paid providers: Hunter and Tomba (optional)
These are only needed if you want more coverage. Check each signup page; some require a business email. Free tiers at the time of writing (check current terms): **Hunter** 50 credits a month (a found email costs 1 with its verification included, a separate verification 0.5; "not found" and "unknown" are free); **Tomba** 25 searches a month, at most 5 a day, and no verifications listed. **Check deliverability** with Tomba is therefore off; set `TOMBA_VERIFICATION=on` if your plan includes them.

1. Put the key in `server/.env` (`HUNTER_API_KEY`, or `TOMBA_API_KEY` and `TOMBA_API_SECRET`) and restart. Never paste keys anywhere else; the app only ever shows "Key configured".
2. In **Settings → Paid providers**, tick **Allow Hunter.io** / **Allow Tomba.io**. Each provider has its own consent, off by default; switching it off takes effect for the next request. Every change is recorded in the audit log.
3. On a contact's page, **Find email** or **Check deliverability** opens a confirmation showing exactly what will be sent (first name, last name and company domain, or just the email address), the cost and the credits left. Nothing is sent until you confirm.

What you get:
- A found email is stored with the provider as its source, as **Public** (or **Inferred** for a pattern guess). It is never Verified, never sendable until you confirm it, and never replaces an email you confirmed or a stronger one (it is kept as an alternative).
- A deliverability result (deliverable / risky / undeliverable) is shown beside the email. It never changes the email's status or makes it sendable.
- Discovery never calls Hunter or Tomba, and there are no automatic lookups.
- Monthly budgets (defaults: Hunter 50, Tomba 25) stop calls before they are made. A failed call that the provider did not charge for is refunded.

## 7. Data and backups
- All data is in `server/data/app.db` (SQLite), and uploaded resumes are in `server/data/uploads/`.
- To back up, stop the server and copy the `server/data` folder.
- To start fresh, stop the server and delete `server/data/app.db*`. Migrations recreate it on the next start.
- **Restore:** stop the server and put the copied `server/data` folder back. Copy all `app.db*` files together (SQLite
  keeps recent writes in `app.db-wal`).
- **What a backup must contain:** the whole `server/data` folder (`app.db` with any `app.db-wal`/`app.db-shm`,
  `uploads/` with your resumes, and `sessions.json`, which only keeps you signed in), **and** your `.env`, kept
  separately and privately: without the same `TOKEN_ENCRYPTION_KEY` the restored Gmail connection can't be used.
- **Copy files only while the server is stopped.** A plain copy of `app.db` while the server runs can miss recent
  writes or be inconsistent. `npm run db:backup` (below) takes a safe online copy while it runs, and so does every
  rollback command.
- **The server (AWS EC2):** `DATA_DIR=/data`, the EBS volume. The database, its WAL files, resumes, `sessions.json`
  and backups then all live there. See DEPLOYMENT.md, including how to move this local install to it (section 14).
- **Migrations** run automatically when the server starts. Back up before updating. Commands (from the repo root):

  | Command | What it does |
  |---|---|
  | `npm run migrate` | Applies pending migrations (the server also does this on start). |
  | `npm run migrate:status` | Lists applied migrations with their batch, pending ones and a leftover lock. Changes nothing. |
  | `npm run migrate:rollback:one` | Shows the one newest migration it would undo. Add `-- --yes` to undo it. |
  | `npm run migrate:rollback:batch` | Shows the whole last batch it would undo. Add `-- --yes` to undo it. |
  | `npm run migrate:rollback` | The original command: the same as `migrate:rollback:batch`, and now also asks for `--yes`. |
  | `npm run migrate:unlock` | Frees a lock left by a crashed migration run. Changes no table. |
  | `npm run db:backup` | An online copy of the database in `server/data/backups/` (or `-- --out <folder>`). Safe while the server runs. |
  | `npm run db:check` | Integrity, migrations, record counts and missing resume files. Read-only; shows counts, never contents. |

  Every rollback first saves a copy of the database in `server/data/backups/` and stops if it can't. With
  `NODE_ENV=production` a rollback also needs `--allow-production`. Rolling back deletes what the migration added,
  data included; on most installs the last batch is **every** table. To undo an update, restoring your backup is
  still the safest way.
- **If a migration fails** the server does not start. The whole run is one transaction, so nothing is half-applied:
  fix the cause (or restore the backup) and start again. `migrate:status` shows what is pending.
- **Gmail tokens** are encrypted with `TOKEN_ENCRYPTION_KEY`. If you lose or change the key, your data is intact but
  Gmail must be connected again.

## 8. Tests
```powershell
npm test
```
- Server tests use an in-memory database and fake Google, GitHub, AI, search (Tavily/Serper) and email-finder (Hunter/Tomba) providers. No test calls a real provider.
- They make no network calls and send no email.

## 9. People discovery and review (M7)

### Configuration at a glance
| Setting | Where | Default | What it controls |
|---|---|---|---|
| `EMAIL_SENDING` | `.env` | unset, which means **disabled** | Only the exact value `enabled` lets the app send through Gmail. Anything else (unset, blank, `disabled`, `true`) refuses every send with `503 EMAIL_SENDING_DISABLED` before Gmail is called. Drafting and approving still work. |
| `SEARCH_PROVIDER` + key | `.env` | none | `tavily` is the recommended default. See section 6. |
| Tavily monthly budget | Settings → Paid providers | 900 credits | Checked before every query. When it is used up, search stops with a note. There is no paid fallback. |
| SearXNG | n/a | not available | Decision D3 kept SearXNG optional and out of M7. There is no SearXNG provider yet. Without a search provider, discovery uses the job posting, company pages, the engineering blog and GitHub. |
| Hunter / Tomba | `.env` key **and** Settings → Paid providers | off | Each needs its own consent and runs only when you click **Find email** or **Check deliverability** on one contact. Background discovery never calls them. Budgets: Hunter 50, Tomba 25 a month. |
| AI ranking of people | Settings (`ai_contact_consent`) and the run option `ai_rank` | off | Needs both. Background runs never call AI. |
| `AI_PROVIDER` / `AI_FALLBACK` | `.env` | `ollama` on `127.0.0.1:11434` / `none` | Nothing goes to a cloud model unless you choose one and give consent in Settings. |
| People targeting | A job's Discover page (`GET`/`PUT /api/jobs/:id/people/targeting`) | from the job description | Team, department, roles and locations used to build search queries. The job location and team location are the default context (D10). HR generalists and executives are excluded by default; recruiters are included (D1). |

### Discovery runs
- **Find people** on a job's Discover page queues a background run (`POST /api/jobs/:id/people/runs`) and shows its progress. Only one run per job can be active at a time.
  - You can cancel a run. A run whose worker stopped is retried after its lease expires.
  - A source that fails is reported, and the other sources still run.
- A job keeps at most **25** discovered people (D8). People you add yourself don't count towards this.
- People you **rejected** stay rejected (D9) and are never re-linked.
- People removed with **Delete and forget** are never re-created.

### Reviewing people
Each person shows four separate measures:
- **Identity**: is this the right person? Below 40 is *weak*.
- **Employment**: current, possibly former, or former.
- **Email trust**: user confirmed, verified, public or inferred. A deliverability check never makes an email Verified or sendable (D7).
- **Relevance**: how useful the person is for this job.

Approving or shortlisting someone with weak identity, or who may have left or has left, needs an explicit "I've checked this myself" acknowledgement, which is written to the audit log. Bulk actions skip these people and say why. Since M7.7 this check runs in the same database transaction as the write, so evidence that arrives a moment earlier is always taken into account.

**"Needs a check" after approval (M7.7).** Someone may have been approved before their identity or employment changed, for example when you later mark them as having left. The campaign page, the outreach composer and send panel, and Home's Write emails / Send steps then show a **Needs a check** warning with the reasons. It is only a warning:
- The approval is not revoked.
- Drafting and sending are not blocked.
- The usual checks still apply: an approved contact, an approved draft, a sendable email, the recipient confirmation, `EMAIL_SENDING=enabled` and a connected Gmail.

### Tests for M7
```bash
npm test --workspace server -- m7
```
- This runs the M7 suites: evidence, people runs, providers, targeting, scoring, final validation and migrations.
- They use an in-memory database, synthetic people and fake search, AI, Hunter, Tomba and Gmail providers.
- No test calls a real provider or sends an email.

## 10. Outreach history (M8.1)
The contact page has an **Outreach history** card that lists what happened with that person, newest first and grouped by day: drafts, approvals, sends and their outcomes, connection requests, follow-ups, replies and campaign steps. Each entry links to its job. If the person is linked to more than one job, you can filter by job. "Load more" shows older entries.

- It is read-only and built from records the app already keeps. There is no new table, and each interaction appears once.
- It never shows message bodies, subjects, email addresses or error details. The only free text is a note you typed when recording a status, up to 280 characters.
- "Needs your check" means Gmail's answer was lost, so the app can't tell whether that email went out. Check Gmail "Sent", then resolve it on the message page. The app never resends it on its own.
- If Gmail accepted an email but the app couldn't record it, nothing is half-recorded: the email shows "Needs your check" in the same way. Because Gmail confirmed it, the message page offers only "It was sent", so it can't be sent twice.

The same history is also available from the API:
- `GET /api/contacts/:id/timeline`
- `GET /api/jobs/:id/outreach-timeline`
- `GET /api/jobs/:id/campaign/timeline`

Pages hold 25 entries by default and at most 100. See the reverse-engineering doc, section 6c, for the details.

```bash
npm test --workspace server -- m8
```
This runs the M8 server suites with an in-memory database and a fake Gmail. No email is sent.

## 11. Follow-up reminders (M8.2)
**Follow-ups** (`/followups`, also the Follow-ups tab on the Dashboard) lists who to follow up with, and when. It has five sections: **Overdue**, **Today**, **Upcoming**, **Completed** and **Skipped**. The red badge on the Dashboard pill counts the ones overdue or due today.

- **Times:** you pick a date and time in your own time zone. The app stores them in UTC.
- **After a send:** sending a message schedules its first follow-up automatically, `followup_interval_days` later (Settings).
- **Actions:**
  - **Complete:** you followed up some other way.
  - **Snooze:** 1 day, 3 days or a week.
  - **Reschedule.**
  - **Skip:** stops the campaign's automatic follow-ups for that conversation.
  - **Reopen:** for a completed or skipped follow-up; it needs approving again.
  - **Open:** write, approve and send, after you confirm.
- **Contact page:** shows that person's next follow-up and has a **Schedule** button.
- **Reminders stay in the app:** they appear when you open it or come back to it. No email, browser or push notifications, and no background job.
- **Nothing is sent automatically** when a follow-up becomes due.
- **Rejected contacts:** their follow-ups are left out of the reminders.

```bash
npm test --workspace server -- m8Followups
```

## 12. Replies (M8.3)
- **Record a reply yourself:** on the dashboard's Replies tab, the contact page's Replies card or the message page, click **Record reply**, pick the day it arrived and add an optional note. The conversation becomes "replied" and its open follow-ups show **Closed by reply**.
- **Open in Gmail** appears for emails the app sent (it opens the thread in Gmail's web app).
- **Reply detection is optional and off by default.** Gmail is connected with send-only permission, so the app says "Automatic reply detection is off". To turn it on, click **Enable reply detection** and read the explanation first. It needs the extra `gmail.metadata` permission (headers and labels only, never message text). See [GMAIL_SETUP.md](GMAIL_SETUP.md#optional-reply-detection-m83).
- With it on: **Check for replies**, an automatic check when you open the dashboard or a contact (if the last one is over 15 minutes old), and **Needs your review** for messages the app can't be sure about. Nothing is ever sent because of a reply.

```bash
npm test --workspace server -- m8Replies
```
Fake Gmail and an in-memory database: no Gmail call is made.

## 13. Campaign performance (M8.4)
- **Dashboard → Performance** shows campaign, email, reply and follow-up figures for the last 30 days, 90 days, 12 months or all time, in your browser's time zone (weeks start on Monday). Each chart has **Show as table**.
- Each started campaign's page shows a **Performance (all time)** strip for that campaign.
- Everything is computed from what the app recorded, on each request. Opening these pages sends nothing, schedules nothing, never checks Gmail and changes no record.
- **Not shown, because Gmail sending can't observe them:** opens, clicks and delivery. Paused and completed campaigns are not tracked either.
- A reply counts **once per person**. Messages awaiting your review and dismissed messages never count. Reply rates appear once 5 or more people have been emailed.
- "Approved now" in the funnel is each person's **current** review state: the app keeps no approval history.

```bash
npm test --workspace server -- m8Analytics
```
Synthetic records in an in-memory database, including a 5,000-conversation performance check.

## 14. M8 at a glance (outreach, follow-ups, replies, performance)

**What it does**
- **Outreach history (M8.1):** every email attempt, message change and campaign step on one timeline per contact, job
  and campaign. Each fact is shown once, from the record that owns it.
- **Follow-ups (M8.2):** reminders, never automatic sends. At most one open follow-up per conversation.
- **Replies (M8.3):** record a reply yourself, or optionally let the app detect replies from the contact's exact
  address in the thread it sent. Anything uncertain waits for your review.
- **Performance (M8.4):** read-only figures from what the app recorded.

**Sending safeguards**
- Nothing is sent without your approval and a confirmation of the exact recipient.
- Sending is off unless `EMAIL_SENDING=enabled`.
- Each email has an idempotency key, so a double click or a retry can't send it twice. A Gmail-confirmed send can
  never be sent again.
- If the connection drops mid-send, the email is marked "outcome unknown" and never retried by itself: you decide.
- Before a follow-up email is sent (with reply detection on), the thread is checked. A new reply, or one awaiting your
  review, stops the send.

**Time zones**
- Times are stored in UTC.
- Follow-up times and the Performance tab use your browser's time zone, or the server's if it can't tell.
- The dashboard's date filters use the server's local day.
- Weeks start on Monday.

**Not supported**
- Opens, clicks, delivery confirmation.
- Automatic replies or automatic outreach.
- Reading message text: the optional permission reads headers and labels only.
- Paused or completed campaign states.
- LinkedIn reply detection: LinkedIn replies are the ones you mark.

```bash
npm test --workspace server -- m8EndToEnd
```
End-to-end journeys across M8.1–M8.4 with a fake Gmail and an in-memory database.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Invalid environment configuration` | Fix the variable named in the message (often a malformed `TOKEN_ENCRYPTION_KEY`) |
| `npm ci` runs `node-gyp` / asks for Visual Studio | Make sure the repo's `.npmrc` (`ignore-scripts=true`) is present and that you run npm from the repo root. Check it with `npm config get ignore-scripts`, which should print `true`. |
| "AI provider not configured" | Set `GEMINI_API_KEY` and restart |
| Gemini `429` / quota | You hit the free-tier limit; wait (daily quotas reset at midnight Pacific) or switch `GEMINI_MODEL` |
| Gmail asks to reconnect weekly | Your OAuth app is in "Testing" mode; see GMAIL_SETUP.md |
| Job URL can't be extracted | The site blocks bots, or the page needs JavaScript. Paste the description instead. |

## Outreach campaigns
Open a job and click **Outreach campaign**:
1. **Start Outreach Campaign.** Pick approved contacts and the channels.
   - The app drafts a LinkedIn connection note for each contact with a profile. The note stays within Settings → *LinkedIn invitation-note limit*: 200 characters for free accounts, 300 for Premium. Free accounts also get only a few personalised notes per month.
   - It drafts an email for each contact with a verified or user-confirmed address.
2. **Approve clean drafts.** Drafts with open fact-check flags stay as drafts until you fix them in the composer.
3. **Review & start campaign.** The modal lists every email exactly as it will be sent (recipient, subject, body). Only the ones you tick are sent through Gmail, with the usual daily limit and duplicate protection.
4. **LinkedIn is always manual:**
   - Copy the note → Open profile → Connect → Add a note → Send → click **I sent it**.
   - When they accept, click **They accepted**. A referral request is drafted. Copy it, send it from LinkedIn messaging, then click **I sent it**.
   - The app never logs in to LinkedIn, never automates it, and never claims a LinkedIn action happened until you confirm it.
5. **Follow-ups:**
   - Scheduled from the last outreach date (Settings: follow-up interval, max follow-ups per thread), one at a time.
   - Shown as *Follow-up due* and drafted/sent from the Follow-ups page.
   - **Replied**, **Not interested** or **Close** stops every channel for that contact.

## Local AI with Ollama (default AI provider)

The app uses a local model through [Ollama](https://ollama.com) by default (`AI_PROVIDER=ollama`). Nothing is sent to a cloud AI, so the "Allow sending profile and resume data to a cloud AI provider" setting is **not needed** for local use.

1. Install Ollama for Windows from https://ollama.com/download and start it (the tray app runs the server on `http://127.0.0.1:11434`; or run `ollama serve`).
2. Pull the models:
   ```
   ollama pull qwen2.5:3b
   ollama pull nomic-embed-text
   ```
3. In `.env`: `AI_PROVIDER=ollama`, `OLLAMA_MODEL=qwen2.5:3b` (see `.env.example` for all `OLLAMA_*` options). Restart the server.
4. Open **Settings → AI provider**. It should say **Ready**.

**Hardware notes (8 GB RAM, 4 GB VRAM).**
- Use a 3–4B instruct model at the default Q4 quantization: `qwen2.5:3b` (default), `qwen3:4b` (set `OLLAMA_THINK=false`), `llama3.2:3b`, `phi4-mini` or `gemma3:4b`. 7–8B models don't fit in 4 GB VRAM and run slowly from system RAM.
- The context window is 4096 tokens by default. It grows to `OLLAMA_MAX_CTX` (8192) only for long resumes or job descriptions, and Ollama reloads the model when it changes. Source text is trimmed to fit.
- Recommended Ollama server settings (Windows: System → Environment Variables, then restart Ollama): `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`, `OLLAMA_MAX_LOADED_MODELS=1`, `OLLAMA_NUM_PARALLEL=1`.
- Close heavy browser tabs while generating. Using `npm start` (built client) instead of `npm run dev` saves memory.

**Model compatibility.**
- Structured output sends a JSON Schema in Ollama's `format` field. This needs Ollama ≥ 0.5. If a server or model can't use the schema, the app retries once with plain JSON mode. Every answer is still validated, and invalid answers are retried once.
- Reasoning models (qwen3, deepseek-r1) think before answering, which is slow on this hardware. Set `OLLAMA_THINK=false`, but only for models that support thinking (others may reject the flag).
- Small models write weaker prose and may miss fields. The fact-check guardrail and the review steps stay on for every provider.

**Switching providers.**
- Ollama (local): `AI_PROVIDER=ollama`.
- Gemini (cloud): `AI_PROVIDER=gemini` + `GEMINI_API_KEY`. Turn on the cloud-consent setting for resume extraction and message generation.
- Fallback: `AI_PROVIDER=ollama` + `AI_FALLBACK=gemini` + `GEMINI_API_KEY`. Gemini is used only when Ollama is unreachable, times out or lacks the model, **and** the cloud-consent setting is on. Without consent, the request fails with a message that says so.
- `mock` is for automated tests only.

**Troubleshooting.**

| Symptom | Fix |
|---|---|
| "Can't reach Ollama … connection refused" | Start Ollama (tray app or `ollama serve`). Check `OLLAMA_BASE_URL` |
| "Model … is not installed" | `ollama pull <OLLAMA_MODEL>` |
| "Ollama did not answer within … s" | First load is slow. Try a smaller model, raise `OLLAMA_TIMEOUT_MS`, close other apps |
| "answer was cut off" | Raise `OLLAMA_NUM_PREDICT` (and `OLLAMA_MAX_CTX`), or shorten the input |
| Messages flagged a lot by the fact-check | Normal for small models. Edit the draft or regenerate |
