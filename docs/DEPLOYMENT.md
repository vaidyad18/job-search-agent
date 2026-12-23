# Deploying (₹0)

Two free ways to put the app online. Both keep the same protections: one password sign-in, a server-side proxy
credential, host and origin checks, CSRF tokens and rate limits. Email sending stays off unless you set
`EMAIL_SENDING=enabled`.

- **Parts A and B: laptop backend.** Frontend on Cloudflare Pages, backend (Express, SQLite, resumes, Ollama) on your
  Windows laptop through a Cloudflare Tunnel. Works only while the laptop is on. Local AI (Ollama) available.
- **Part C: cloud backend (R1.3).** Frontend on Vercel Hobby, backend in a container on Railway Free with a persistent
  volume. Works with the laptop off. **No AI** (`AI_PROVIDER=none`): Ollama stays on your computer.

The rest of this section and Parts A and B describe the laptop setup.

| | Part A: Quick Tunnel + password (current) | Part B: named tunnel (future, optional) |
| --- | --- | --- |
| Needs a domain on Cloudflare | No | Yes |
| Tunnel URL | random `*.trycloudflare.com`, **new on every start** | fixed `api.<domain>` |
| Who may use the app | your password (backend session) | your password, optionally plus Cloudflare Access |
| Pages → backend credential | shared secret (`PROXY_SHARED_SECRET`) | shared secret and/or an Access service token |
| Uptime | best effort, for testing | production |

Placeholders: `<project>` (your Pages project name, so the site is `https://<project>.pages.dev`).
Never commit secrets; `.env` is git-ignored. Never paste a password, hash or secret into a chat, issue, screenshot or doc.

---

# Part A: Quick Tunnel + password sign-in

```
Browser ──► https://<project>.pages.dev            (Pages: static app — shows the login screen)
              └─ /api/*  → Pages Function
                   • state-changing requests must come from this site (Origin check)
                   • forwards an allowlist of headers + ONLY the app's session cookie
                   • adds X-Proxy-Auth: <shared secret>   (never sent to the browser)
                        └─► https://<random>.trycloudflare.com   (public URL, no Cloudflare login)
                              └─► cloudflared ──► http://127.0.0.1:4000  Express
                                    1. exact Host (ALLOWED_HOSTS)          → else 403
                                    2. X-Proxy-Auth = shared secret        → else 401 PROXY_AUTH_REQUIRED/DENIED
                                    3. X-Requested-With + Origin = CLIENT_ORIGIN on writes → else 403 CSRF_REJECTED
                                    4. /api/auth/* (session check, login, logout) — login rate-limited
                                    5. every other /api route: valid session  → else 401 AUTH_REQUIRED
                                                    writes: session CSRF token → else 403 CSRF_REJECTED
                                          └─► SQLite, resumes, Ollama (127.0.0.1:11434, never tunnelled)
```

The login screen is only the front door. **The backend refuses every data request without a valid session**, so
calling the API directly (through Pages or straight at the tunnel URL) gets nothing without the password.

### How the sign-in works

- **Password:** only an scrypt hash (Node's built-in crypto, N = 2^17, r = 8, p = 1, random 16-byte salt) is stored, in
  the laptop's `.env` as `APP_PASSWORD_HASH`. Checked in constant time. The password itself is stored nowhere.
- **Session:** after a correct password the server creates a random 32-byte session id and sets it as a cookie signed
  with `SESSION_SECRET` (HMAC-SHA256). The server keeps only a SHA-256 of the id in `server/data/sessions.json` (mode
  600, git-ignored), so sessions survive a backend restart. Every sign-in issues a new id (rotation); the old one stops
  working.
- **Cookie:** `__Host-jsa_session`, `HttpOnly` (JavaScript can't read it), `Secure`, `SameSite=Lax`, `Path=/`, no
  `Domain` — so it belongs to `<project>.pages.dev` only. Lifetime `SESSION_TTL_HOURS` (default 168 = 7 days).
- **CSRF:** writes need the `X-Requested-With` header, an `Origin` equal to `CLIENT_ORIGIN`, and a per-session CSRF
  token (sent by the app in `X-CSRF-Token`). Sign-in itself needs the header and the exact Origin, so another site can't
  sign your browser in or out.
- **Rate limit:** 5 failed sign-ins per visitor IP per 15 minutes (the IP Cloudflare reports to the Pages Function), plus
  a global limit of 30 failures per 15 minutes. Errors are always just "Incorrect password".
- **Sign-out** deletes the session on the server and clears the cookie. Changing `APP_PASSWORD_HASH` or
  `SESSION_SECRET` signs out every session.

## A1. Prepare the laptop (Windows)

1. Back up `server/data/` (the SQLite database `app.db` and `uploads/resumes/`).
2. Pull the branch and install: `git pull`, then `npm ci` in the repo root. `npm test` should pass.
3. Ollama: `ollama pull qwen2.5:3b`. Ollama must listen on `127.0.0.1` only: do **not** set `OLLAMA_HOST=0.0.0.0`.
   Check with `netstat -ano | findstr 11434`: the address must be `127.0.0.1:11434`.
4. Install `cloudflared` (no Cloudflare account login is needed for a Quick Tunnel).

## A2. Generate the credentials (on the laptop, once)

Run these in the repo root. Nothing is sent anywhere and nothing is written to disk; copy what they print.

1. **Password hash** — you type the password twice; it is hidden and never printed:

   ```bash
   npm run auth:hash-password -w server
   ```

   It prints one line, `APP_PASSWORD_HASH=scrypt:17:8:1:…`. Use a long passphrase (at least 12 characters; 4+ random
   words is good). Store the password itself in your password manager.

2. **Session secret** and **proxy secret** — run this twice, once for each (they must be different):

   ```bash
   npm run auth:secret -w server
   ```

Where each value goes:

| Value | Laptop `.env` | Pages secret |
| --- | --- | --- |
| `APP_PASSWORD_HASH` | yes | **no** |
| `SESSION_SECRET` | yes | **no** |
| `PROXY_SHARED_SECRET` | yes | yes (same value) |

Pages never needs the password hash or the session secret.

## A3. Pages project

1. Workers & Pages → Create → Pages → connect the Git repository and branch.
2. Build settings:
   - Framework preset: None
   - **Root directory: `/`** (the repo root — the `functions/` folder must be inside it)
   - **Build command:** `npm ci && npm run build`
   - **Build output directory:** `client/dist`
3. Variables (Settings → Variables and Secrets; Production, and Preview only if you use previews):
   - `NODE_VERSION` = `22` (anything ≥ 20.12) — plain text
   - `API_ORIGIN` = the current tunnel URL, e.g. `https://random-words.trycloudflare.com` (https, no path) — plain text
   - `PROXY_SHARED_SECRET` = the proxy secret from A2 — **type: Secret** (encrypted, not shown again)
   - Leave `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` **unset**.
4. If a value is missing or malformed, every `/api` request answers `503 PROXY_NOT_CONFIGURED` (fail closed).

A variable change only applies to **new deployments**: after editing one, redeploy
(Deployments → latest → ⋯ → Retry deployment).

Use the production URL `https://<project>.pages.dev`. Preview URLs (`https://<hash>.<project>.pages.dev`) are refused for
sign-in and writes, because their Origin is not `CLIENT_ORIGIN`.

## A4. Laptop `.env` (repo root)

Edit your existing `.env`; do not replace it. Keep `TOKEN_ENCRYPTION_KEY` unchanged, otherwise saved Gmail tokens
become unreadable.

```
NODE_ENV=production
HOST=127.0.0.1
PORT=4000
CLIENT_ORIGIN=https://<project>.pages.dev
ALLOWED_HOSTS=<random-words>.trycloudflare.com
PROXY_SHARED_SECRET=<proxy secret from A2>
APP_PASSWORD_HASH=<the line printed in A2>
SESSION_SECRET=<session secret from A2>
SESSION_TTL_HOURS=168
EMAIL_SENDING=disabled
GOOGLE_REDIRECT_URI=https://<project>.pages.dev/api/gmail/oauth/callback
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
TOKEN_ENCRYPTION_KEY=…   (unchanged)
AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5:3b
```

- `CLIENT_ORIGIN` must be exactly the Pages URL (https, no trailing slash): sign-in and every write are checked against it.
- `ALLOWED_HOSTS` is the bare tunnel hostname: no `https://`, no port, no wildcard. It must match exactly.
- Leave `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` **empty**.
- `EMAIL_SENDING=disabled` (also the default whenever it is unset, in every environment): Gmail can be connected and drafts approved, but
  every send stops with `503 EMAIL_SENDING_DISABLED` before Gmail is called; nothing is recorded as sent and the
  outreach stays approved. Set `enabled` only when you decide to send real email from the deployment.
- The server **refuses to start** with `NODE_ENV=production` (or with `ALLOWED_HOSTS` set) unless the password hash, the
  session secret and the proxy secret are all present and strong. Its error message names the setting, never the value.
  In production there is no localhost bypass.

**Local development is unchanged:** without `NODE_ENV=production`, `ALLOWED_HOSTS`, `PROXY_SHARED_SECRET`,
`APP_PASSWORD_HASH` and `SESSION_SECRET`, the app runs at `http://localhost:5173` with no sign-in, local-only, and
refuses anything arriving through Cloudflare. (Setting only `APP_PASSWORD_HASH` + `SESSION_SECRET` locally turns on the
login screen locally too.) Keep a separate copy of `.env` for each mode if you switch often.

## A5. Start (every time)

The tunnel URL changes on every `cloudflared` start, so the order matters:

1. Start the tunnel to port 4000 **only**:

   ```bash
   cloudflared tunnel --url http://127.0.0.1:4000
   ```

   Copy the `https://<random-words>.trycloudflare.com` URL it prints. Never run a tunnel to 11434 or any other port.
2. Put that hostname into the laptop `.env` as `ALLOWED_HOSTS`, then start (or restart) the backend:

   ```bash
   npm start -w server
   ```

3. In Pages, set `API_ORIGIN` to the URL and redeploy.

### When the tunnel URL changes

Only two things change: **`ALLOWED_HOSTS` + backend restart**, and **`API_ORIGIN` + Pages redeploy**. The password,
the secrets, `CLIENT_ORIGIN`, Google OAuth and your sign-in stay the same (sessions survive the backend restart).
Restarting only the backend, not `cloudflared`, keeps the URL.

Disable sleep while you want the site reachable. If `cloudflared` stops, the URL is gone and you repeat A5.

## A6. Sign in and out

- Open `https://<project>.pages.dev`. You see the login screen. Enter the password. You stay signed in across page
  reloads until the session expires (`SESSION_TTL_HOURS`) or you sign out.
- **Sign out:** Settings menu (gear, top right) → **Sign out**. The session is deleted on the server and the cookie is
  cleared.
- When a session expires, the next action brings back the login screen ("Your session ended…"). The page URL is kept,
  so you continue where you were after signing in.

## A7. Rotating credentials

- **Change the password:** run `npm run auth:hash-password -w server`, replace `APP_PASSWORD_HASH` in `.env`, restart the
  backend. Every existing session is signed out.
- **Rotate the session secret:** run `npm run auth:secret -w server`, replace `SESSION_SECRET`, restart. Every existing
  session is signed out. Do this if you think a cookie or the secret leaked.
- **Rotate the proxy secret:** generate a new one, put it in **both** the laptop `.env` and the Pages secret
  `PROXY_SHARED_SECRET`, restart the backend and redeploy Pages. Until both match, the site answers
  `502 PROXY_AUTH_REJECTED`.
- **Sign out everywhere without changing anything:** stop the backend, delete `server/data/sessions.json`, start again.

## A8. Gmail OAuth with a temporary tunnel URL

The tunnel URL never appears in the OAuth flow, so it never has to be registered with Google:

- The browser always talks to `https://<project>.pages.dev`. "Connect Gmail" sends you to Google with
  `redirect_uri` = `GOOGLE_REDIRECT_URI` = `https://<project>.pages.dev/api/gmail/oauth/callback`, a stable URL.
- Google sends your browser back there with a normal top-level navigation, so the browser includes the session cookie
  (`SameSite=Lax` allows exactly this). The Function forwards the callback through the tunnel with the secret; the
  backend checks your session, then the OAuth `state` (single-use, 10 minutes, PKCE), then redirects to
  `CLIENT_ORIGIN/settings?gmail=connected`.
- A callback without a valid session connects nothing: you are sent back to the app with "You were signed out. Sign in,
  then connect Gmail again." The code is never exchanged.
- Default scopes: `openid email gmail.send`. Reply detection (M8.3) adds `gmail.metadata` only when you click
  **Enable reply detection**; it uses the same callback, so nothing else changes here. Stored tokens stay encrypted with
  `TOKEN_ENCRYPTION_KEY`.

In Google Cloud Console → APIs & Services → Credentials → your OAuth client (Web application), add the **Authorized
redirect URI** `https://<project>.pages.dev/api/gmail/oauth/callback` once. Keep the `localhost` one for local
development. Never add a `trycloudflare.com` URL. While the consent screen is in **Testing**, Google expires refresh
tokens after about 7 days: reconnect Gmail when that happens.

## A9. Verify (in this order)

1. On the laptop: `curl -i http://127.0.0.1:4000/api/health` → **401 `PROXY_AUTH_REQUIRED`** (no localhost bypass).
2. From anywhere: `curl -i https://<random-words>.trycloudflare.com/api/health` → **401 `PROXY_AUTH_REQUIRED`**.
   Never test with the real secret on the command line.
3. Signed out, through Pages: `curl -i https://<project>.pages.dev/api/profile` → **401 `AUTH_REQUIRED`**, and
   `curl -i https://<project>.pages.dev/api/auth/session` → `{"required":true,"authenticated":false}`.
4. Cross-site write: `curl -i -X POST https://<project>.pages.dev/api/auth/login -H "Origin: https://example.com"`
   → **403 `CSRF_REJECTED`**.
5. In a browser: open `https://<project>.pages.dev` → login screen. A wrong password shows "Incorrect password."; the
   right one opens the app. Reload: still signed in. In the browser's developer tools (Application → Cookies) the
   `__Host-jsa_session` cookie shows HttpOnly ✓, Secure ✓, SameSite Lax, no Domain other than the Pages host.
6. Settings → AI is reachable and the dashboard loads.
7. Connect Gmail; you return to `…/settings?gmail=connected`. Approving a draft shows that sending is turned off.
8. Sign out → login screen; reload → still the login screen.
9. Only if you decide to test real sending: set `EMAIL_SENDING=enabled`, restart, and send one email **to an address you
   own**. Set it back to `disabled` afterwards.

## A10. Troubleshooting

| Symptom | Meaning |
| --- | --- |
| `503 PROXY_NOT_CONFIGURED` | A Pages variable is missing/invalid (A3), or the change wasn't redeployed. |
| `502 PROXY_AUTH_REJECTED` | The backend refused the proxy secret: Pages and laptop `PROXY_SHARED_SECRET` differ. |
| `502 API_UNREACHABLE` | Laptop off/asleep, backend not running, tunnel stopped, or `API_ORIGIN` is an old tunnel URL. |
| `403 HOST_NOT_ALLOWED` | `ALLOWED_HOSTS` doesn't match the current tunnel hostname (A5 step 2). |
| `403 CSRF_REJECTED` on sign-in | You opened a preview URL, or `CLIENT_ORIGIN` isn't exactly `https://<project>.pages.dev`. |
| `401 AUTH_REQUIRED` | Not signed in, or the session expired / was signed out. Sign in again. |
| "Incorrect password." | Wrong password — or `APP_PASSWORD_HASH` was generated from a different password. |
| `429 LOGIN_RATE_LIMITED` | Too many failed attempts. Wait 15 minutes (or restart the backend to reset the counters). |
| Signed out after every backend restart | `server/data/sessions.json` can't be written (check folder permissions). |
| `503 EMAIL_SENDING_DISABLED` | Expected while `EMAIL_SENDING=disabled`. Nothing was sent. |
| Backend exits at start | Read its message: missing/weak/malformed setting, or `SESSION_SECRET` equal to `PROXY_SHARED_SECRET`. |
| `cloudflared` won't start a Quick Tunnel | A `config.yml` in `%USERPROFILE%\.cloudflared\` may interfere; move it aside while using a Quick Tunnel. |
| `524` after ~100 s | Cloudflare's limit for one response. Draft in smaller batches; long people searches may hit it. |

## A10a. Updating the app (backups and migrations)

1. Stop the backend and **copy `server/data`** (database and resumes) somewhere safe. This copy is your recovery point.
2. Pull the new version and run `npm ci` from the repo root.
3. Start the backend. It applies new database migrations by itself on start (`Batch N: …` in the log).
4. If something is wrong, stop the backend and put the copied `server/data` back. That is the supported way back.

Keep a private copy of `.env` too: the backup needs the same `TOKEN_ENCRYPTION_KEY` to use the saved Gmail connection.

Restoring the copy is the supported undo. The rollback commands (`npm run migrate:status`, `migrate:rollback:one`,
`migrate:rollback:batch`, see SETUP section 7) only preview unless you add `--yes`, save a database copy first, and
refuse under `NODE_ENV=production` without `--allow-production`. On an install whose tables were all created on the
first start, the last batch is every table: a batch rollback deletes all your data.

## A11. Security limitations of this free setup

- **One password protects everything.** There is no second factor and no account recovery. Use a long, unique
  passphrase. Anyone who has it has full access to your data and (if enabled) Gmail sending.
- **The site and the tunnel URL are public.** Anyone can load the login screen and try passwords (rate-limited), and
  anyone who learns the tunnel URL can send requests to your laptop (refused without the proxy secret, but they still
  arrive, are logged and count against the general rate limit).
- **Lockout by others is possible.** The global sign-in limit (30 failures / 15 minutes) stops distributed guessing but
  lets someone else keep you locked out while they keep trying. A backend restart resets the counters.
- **Static secrets.** The proxy secret and session secret don't expire on their own; rotate them (A7) if they may have
  leaked. The proxy secret is stored in Pages (encrypted) and in your `.env`; the hash and session secret only in `.env`.
- **Sessions are bearer tokens.** A stolen session cookie works from anywhere until it expires or you sign out (it is
  HttpOnly, Secure and host-only, which makes stealing it hard, but not impossible, e.g. with malware on your machine).
- **Quick Tunnels are for testing:** no uptime guarantee, request limits, a new URL on every start, and a ~100-second
  response limit.
- **Everything runs on your laptop.** If the laptop is compromised, so are the database, resumes, `.env` and tokens.
  Keep it updated and use disk encryption (BitLocker).
- Real email sending is off by default in production and must be enabled explicitly.

---

# Part B: named tunnel (future work — not needed now)

When you own a domain on Cloudflare you can replace the Quick Tunnel with a **named tunnel**: the API hostname then
never changes (no more `ALLOWED_HOSTS` / `API_ORIGIN` updates). This works **without Cloudflare Access**: keep the
password sign-in and the shared secret exactly as in Part A and change only the URLs.

## B1. Named tunnel (only port 4000)

1. `cloudflared tunnel login`, then `cloudflared tunnel create job-agent` (note the tunnel ID).
2. `cloudflared tunnel route dns job-agent api.<domain>`
3. `%USERPROFILE%\.cloudflared\config.yml`:

   ```yaml
   tunnel: <tunnel-id>
   credentials-file: C:\Users\<you>\.cloudflared\<tunnel-id>.json
   ingress:
     - hostname: api.<domain>
       service: http://127.0.0.1:4000
     - service: http_status:404
   ```

   Do **not** add `httpHostHeader` and do **not** add any rule for port 11434.
4. `cloudflared service install` (as administrator) so it survives restarts.

## B2. Settings

- Pages: `API_ORIGIN` = `https://api.<domain>`; optionally a custom domain `app.<domain>` for the site.
- Laptop `.env`: `ALLOWED_HOSTS=api.<domain>`; if you use `app.<domain>`, also `CLIENT_ORIGIN=https://app.<domain>` and
  `GOOGLE_REDIRECT_URI=https://app.<domain>/api/gmail/oauth/callback` (add that redirect URI in Google Cloud Console and
  reconnect Gmail).

## B3. Optional: add Cloudflare Access as an extra layer

Only if you later activate Cloudflare Zero Trust (Cloudflare may ask for a payment method even on the free plan). The
code supports it; the password sign-in stays required either way.

- **API (`api.<domain>`):** Access application with policy Action **Service Auth**, Include a **Service Token**
  (`pages-proxy`). Its AUD tag → laptop `CF_ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) + `CF_ACCESS_AUD`. Put
  the token in Pages secrets `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`. With both `PROXY_SHARED_SECRET` and the
  `CF_ACCESS_*` settings, the backend requires both.
- **Site:** an Access application for `app.<domain>`, `<project>.pages.dev` and `*.<project>.pages.dev` allowing your
  email. Setting Pages `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD` (that application's AUD) makes the Function verify the
  Access login too.

| Symptom (Part B with Access) | Meaning |
| --- | --- |
| `401 ACCESS_REQUIRED` | Not signed in to Access, or Pages `CF_ACCESS_AUD` / team domain is wrong. |
| `502 ACCESS_PROXY_UNAUTHORIZED` | The API's Access app rejected the service token (wrong ID/secret, expired, or policy). |
| `401 ACCESS_DENIED` from the API | Laptop `CF_ACCESS_AUD` doesn't match the API application, or clock skew > 60 s. |
| `503 ACCESS_UNAVAILABLE` | The backend couldn't fetch Access signing keys. |

---

# Part C: Vercel frontend + Railway backend (cloud, laptop can be off)

Implemented in R1.3, **not deployed yet**. Provider terms were checked on 2026-12-23 (Railway Free: no card, $5 of usage a
month, one 0.5 GB volume, services sleep when idle). Re-check them before you start: free plans change.

```
Browser ──► https://<project>.vercel.app                (Vercel Hobby: static app)
              └─ /api/*  → rewrite → Vercel Function api/proxy.js (same code as the Pages Function)
                   • writes must come from this site (Origin check)
                   • forwards an allowlist of headers + ONLY the session cookie
                   • adds X-Proxy-Auth: <shared secret> and X-Proxy-Client-IP (Vercel's x-real-ip)
                   • 4.5 MB body cap, 55 s timeout, wakes a sleeping backend (GET retried once; writes never)
                        └─► https://<service>.up.railway.app     (Railway Free, one container)
                              Express in Docker, as user `node`, HOST=0.0.0.0, PORT from Railway
                              host check → proxy secret → CSRF → session (same as Part A)
                              └─► /data  (Railway volume, 0.5 GB): app.db (+WAL), uploads/resumes, sessions.json, backups/
                              No Ollama. AI_PROVIDER=none, AI_FALLBACK=none.
```

## C1. What is implemented (in the repository)

| Piece | File | Notes |
| --- | --- | --- |
| Backend image | `Dockerfile`, `.dockerignore`, `deploy/docker-entrypoint.sh` | Node 22. No compiler (better-sqlite3 ships Linux binaries, checked at build). Starts as root only to take ownership of the volume, then runs as `node` with `umask 077` and no way to regain privileges. No `.env`, data, tests or frontend in the image. |
| Persistent data | `DATA_DIR` (`server/src/config/env.js`, `dataDir.js`) | `DATA_DIR=/data` puts the database, WAL files, resumes, `sessions.json` and migration backups on the volume. Paths outside it are refused. Folders `0700`, files `0600`. |
| AI off | `AI_PROVIDER=none` (`server/src/ai/providers/none.js`) | Nothing contacted. AI features show "AI is turned off on this server" and their manual paths work. `AI_FALLBACK` stays `none`. |
| Vercel proxy | `api/proxy.js`, `vercel.json` | Reuses `functions/api/[[path]].js`. SPA fallback to `index.html`; `/api/*` rewritten to the function. |
| Resume limit | 4 MB, server and browser | Keeps a whole upload under Vercel's 4.5 MB request limit. Refused, never truncated. |
| Backups and checks | `npm run db:backup`, `npm run db:check` | Online backup (safe while running); integrity, migrations, record counts and resume files (counts only). |

## C2. Manual steps (provider setup, not done yet)

Do these yourself; none of them has been done. Use placeholders until you have the real values.

1. **Secrets** (on your computer, once). `npm run auth:hash-password -w server` → `APP_PASSWORD_HASH`;
   `npm run auth:secret -w server` twice → `SESSION_SECRET` and `PROXY_SHARED_SECRET` (different values);
   `TOKEN_ENCRYPTION_KEY`: keep the one from your laptop `.env` if you will move your data (C4), otherwise a new one.
2. **Railway** (free plan, no card): New project → Deploy from your GitHub repo. Railway finds the `Dockerfile`.
   - Add a **volume** mounted at `/data`.
   - Keep **one replica** (SQLite allows one writer).
   - Settings → Networking → generate the `*.up.railway.app` domain (custom domains are not available on Free).
   - Variables (C3). Do not set a healthcheck path: every API route, `/api/health` included, needs the proxy secret.
3. **Vercel** (Hobby): New project from the same repo, root directory = repository root (`vercel.json` sets the build).
   Environment variables `API_ORIGIN` and `PROXY_SHARED_SECRET` (C3), for Production only. Deploy.
4. **Railway again**: set `CLIENT_ORIGIN` and `GOOGLE_REDIRECT_URI` to the Vercel URL (C3), redeploy.
5. **Google Cloud Console** (only when you want Gmail): add the authorized redirect URI
   `https://<project>.vercel.app/api/gmail/oauth/callback`. Scopes are unchanged.

## C3. Environment variables

**Railway (backend)**. Placeholders only; real values go in Railway's Variables page, never in the repository.

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` (set in the image) |
| `PORT` | set by Railway; the image defaults to 8080 |
| `DATA_DIR` | `/data` (set in the image; must match the volume mount) |
| `APP_PASSWORD_HASH` | from step 1 |
| `SESSION_SECRET` | from step 1 |
| `PROXY_SHARED_SECRET` | from step 1 (same value as on Vercel) |
| `TOKEN_ENCRYPTION_KEY` | 64 hex characters (step 1) |
| `CLIENT_ORIGIN` | `https://<project>.vercel.app` |
| `ALLOWED_HOSTS` | `<service>.up.railway.app` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | only when you set up Gmail |
| `GOOGLE_REDIRECT_URI` | `https://<project>.vercel.app/api/gmail/oauth/callback` |
| `AI_PROVIDER` / `AI_FALLBACK` | `none` / `none` (set in the image) |
| `EMAIL_SENDING` | **leave unset** (off). Set `enabled` only when you mean to send real email. |

There is no `ALLOWED_ORIGINS` setting: `CLIENT_ORIGIN` is the one site allowed to make changes.

**Vercel (frontend)**: `API_ORIGIN` = `https://<service>.up.railway.app` and `PROXY_SHARED_SECRET`. Server-side only:
never name them `VITE_*`, which would put them in the browser bundle.

## C4. Moving your existing data (optional)

Start fresh if you can: sign in, upload your resume again and connect Gmail. To keep your records instead:

1. Stop the app on the laptop.
2. `npm run db:backup -- --out <folder>`: an online copy of `server/data/app.db` (SQLite backup API, file mode 600).
3. Copy `server/data/uploads/` next to it.
4. Keep `.env` privately: the cloud backend needs the **same** `TOKEN_ENCRYPTION_KEY` to use the saved Gmail connection.
5. Transfer the copy privately (never through the repository, a chat or a public link).
6. Restore into the volume as `/data/app.db` and `/data/uploads/`, with the service stopped. *How to copy files into
   a Railway volume (for example with the Railway CLI) has not been verified; confirm it before relying on it.*
7–8. `npm run db:check` on the restored volume: integrity `ok`, record counts equal to the laptop's, `0 missing` resume
   files.
9. Start the service: pending migrations apply on start; `db:check` again.
10. Sign in, open Settings: Gmail shows connected if the key matched.

This procedure is tested with synthetic data (`server/test/r1Cloud.test.js`). Your laptop database is never changed by it.

## C5. Checks after deploying

| Check | Expected |
| --- | --- |
| `https://<service>.up.railway.app/api/health` directly | **401 `PROXY_AUTH_REQUIRED`**. This also proves the container is up. |
| Same with another `Host` | 403 |
| `https://<project>.vercel.app` | login screen |
| Sign in through Vercel; reload; wait 15 min; reload | still signed in (sessions survive sleep and restarts) |
| Upload a synthetic resume under 4 MB, download it, redeploy Railway, download again | same file |
| A file over 4 MB | refused with a message |
| Settings → AI provider | "AI turned off on this server" |
| Settings → Gmail | sending off |
| Railway logs | no passwords, secrets, cookies or email addresses |

## C6. Sleep, cold starts and background tasks (Railway Free)

- **Sleep.** Railway Free runs services serverless: after about 5 to 10 minutes without *outbound* traffic the
  service goes to sleep (whether the process is frozen or stopped is not documented; the app is safe either way), and
  the next request wakes it. The app makes no outbound traffic when idle (SQLite is a
  local file, AI is off), so it **will** sleep.
- **Cold start.** The first request after sleep can take several seconds, and Railway's edge may answer `502` meanwhile.
  The Vercel proxy retries a GET once after 2 s, and otherwise answers **503 `API_STARTING`** ("try again in a few
  seconds"). Writes are never retried automatically.
- **Background tasks do not run while it sleeps.** Job-source checks and cleanup run only while the container is awake;
  scheduled ones catch up on the next wake. Do not rely on anything running on a schedule.
- **Interrupted tasks.** On stop the runner gets 10 s to finish the current task, then releases it. If the container is
  stopped harder, the task's 2-minute lease expires and the next start recovers it:
  - re-runs only task types marked safe to repeat (job discovery, people discovery);
  - never beyond their attempt limit;
  - a stopped process can't write a result for a task it lost.

  A discovery run keeps making outbound requests, so it is unlikely to be put to sleep mid-run; if it is, the run is
  recovered as above.
- **Usage allowance.** $5 a month. A container kept awake around the clock uses roughly that on its own (0.5 GB RAM at
  Railway's listed rates), so let it sleep. When the allowance runs out, Railway stops the service until the next cycle;
  the volume is kept and nothing is billed without a card.

## C7. Backup, rollback and recovery

- **Backups.** The 0.5 GB volume has no automatic backups on Free. Make your own:
  - `npm run db:backup` inside the service, or before any migration or restore;
  - every R1.1 rollback also takes one first;
  - copy backups off the volume (C4, step 5).
- **App rollback.** Redeploy the previous deployment in Railway and in Vercel. The volume is untouched. A rollback to
  an older version whose code predates a migration needs the database restored too (R1.1 commands, SETUP section 7).
- **Lost volume.** Restore the latest backup copy into a new volume (C4, steps 6 to 10).
