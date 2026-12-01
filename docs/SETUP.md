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
| `SEARCH_PROVIDER` + its key | For LinkedIn / web discovery | `tavily` (`TAVILY_API_KEY`), `serper` (`SERPER_API_KEY`), `brave` (`BRAVE_SEARCH_API_KEY`) or `google_cse` (`GOOGLE_CSE_API_KEY` + `GOOGLE_CSE_ID`). Without one, discovery still uses the job posting, team pages, the engineering blog and GitHub. See "Search providers" below. |
| `SEARCH_MAX_QUERIES` | Optional | People-search queries per discovery run (default 12) |
| `EMAIL_SEARCH_MAX_QUERIES` / `EMAIL_SEARCH_MAX_CONTACTS` | Optional | Public email search per run (defaults 10 queries / 8 contacts) |
| `HUNTER_API_KEY`, `TOMBA_API_KEY` + `TOMBA_API_SECRET` | Optional | Email-finder providers, tried in that order when you tick "Email-finder providers". Neither is required. |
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

Pick one provider. Free tiers change often, so check each pricing page before signing up.

| Provider | Free option (check current terms) | Notes |
|---|---|---|
| **Tavily** (tavily.com) | Monthly free credits | Recommended free-first option |
| **Serper** (serper.dev) | Free credits on sign-up | Google results |
| **Brave Search API** | Monthly credit; a card may be required | The old free plan has ended |
| **Google Programmable Search** | Free daily quota | Closed to new customers; only usable if you already have it |

Each run makes at most `SEARCH_MAX_QUERIES` people queries plus `EMAIL_SEARCH_MAX_QUERIES` email queries. A query that fails or is rate-limited is reported, and the other sources still run.

### How emails are found (no paid provider needed)
1. **Company-wide searches** such as `"@acme.com" "Acme" "engineering manager"`, `"@acme.com" careers`, `site:acme.com "@acme.com"`.
2. **Per-person searches** for the top contacts without an email, such as `"Priya Rao" "@acme.com"`.
3. **Reading the pages:** Tavily returns page text directly. With other providers, up to 5 promising pages are fetched, respecting robots.txt.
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

### Optional email-finder providers
These are only needed if you want more coverage. Check each signup page; some require a business email.
- **Hunter.io:** limited free monthly searches.
- **Tomba.io:** its free plan reportedly includes API access.

## 7. Data and backups
- All data is in `server/data/app.db` (SQLite), and uploaded resumes are in `server/data/uploads/`.
- To back up, stop the server and copy the `server/data` folder.
- To start fresh, stop the server and delete `server/data/app.db*`. Migrations recreate it on the next start.

## 8. Tests
```powershell
npm test
```
- Server tests use an in-memory database and fake Google, GitHub and AI providers.
- They make no network calls and send no email.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Invalid environment configuration` | Fix the variable named in the message (often a malformed `TOKEN_ENCRYPTION_KEY`) |
| `npm ci` runs `node-gyp` / asks for Visual Studio | Make sure the repo's `.npmrc` (`ignore-scripts=true`) is present and that you run npm from the repo root. Check it with `npm config get ignore-scripts`, which should print `true`. |
| "AI provider not configured" | Set `GEMINI_API_KEY` and restart |
| Gemini `429` / quota | You hit the free-tier limit; wait (daily quotas reset at midnight Pacific) or switch `GEMINI_MODEL` |
| Gmail asks to reconnect weekly | Your OAuth app is in "Testing" mode; see GMAIL_SETUP.md |
| Job URL can't be extracted | The site blocks bots, or the page needs JavaScript. Paste the description instead. |
