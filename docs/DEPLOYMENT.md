# Deploying: Cloudflare Pages + Cloudflare Tunnel

The ₹0 hybrid setup: the frontend on Cloudflare Pages, the backend (Express, SQLite, resumes, Ollama) on your own
Windows laptop, reached through a Cloudflare Tunnel. **Cloudflare Access protects the site**; the app has no other login.

Two ways to run the tunnel. Both use the same Pages Function and the same backend code:

| | Part A: Quick Tunnel (current) | Part B: named tunnel (later) |
| --- | --- | --- |
| Needs a domain on Cloudflare | No | Yes |
| Tunnel URL | random `*.trycloudflare.com`, **new on every start** | fixed `api.<domain>` |
| Proxy → backend credential | shared secret (`PROXY_SHARED_SECRET`) | Access service token, verified as a JWT |
| Uptime | best effort, for testing | production |

Placeholders: `<project>` (Pages project name), `<team>` (Zero Trust team name), `<domain>` (Part B only).
Never commit secrets; `.env` is git-ignored. Do not paste secrets into chats, issues or screenshots.

---

# Part A: Quick Tunnel

```
Browser ──(Access: your login)──► https://<project>.pages.dev   (Pages)
                                     ├─ /*      → static app (client/dist)
                                     └─ /api/*  → Pages Function
                                          1. verifies your Access login (JWT signature, issuer, audience, expiry)
                                          2. forwards only safe headers, adds X-Proxy-Auth: <shared secret>
                                                └─► https://<random>.trycloudflare.com   (public, no Access)
                                                      └─► cloudflared ──► http://127.0.0.1:4000 (Express)
                                                            Express checks: exact Host, X-Proxy-Auth, CSRF header
                                                                └─► http://127.0.0.1:11434 (Ollama, never exposed)
```

A Quick Tunnel URL is public: anyone who learns it can send requests to it. That is why the backend checks the shared
secret on **every** request, including requests from `localhost`, and fails closed:

| Layer | Check |
| --- | --- |
| Access app for the site | Only your email can open `<project>.pages.dev` and its preview URLs. |
| Pages Function | Verifies your Access login token itself before anything is forwarded. Anonymous or forged visitors never reach the tunnel. |
| Pages Function | Sends only an allowlist of request headers; a client-sent `X-Proxy-Auth` or `CF-Access-*` header is dropped and replaced. The secret is never in a response. |
| Express | Rejects any request without the exact secret (`401 PROXY_AUTH_REQUIRED` / `PROXY_AUTH_DENIED`), compared in constant time. Only the header counts, never a query string or cookie. |
| Express | Allows only the exact tunnel hostname (`ALLOWED_HOSTS`), keeps the CSRF header check, the rate limits and the SSRF/DNS-rebinding protections. Never trusts `X-Forwarded-For`. |
| Express | Refuses to start in production without a strong secret. |
| Tunnel | Points at port 4000 only. Ollama (11434) is never tunnelled. |

## A1. Prepare the laptop (Windows)

1. Back up `server/data/` (the SQLite database `app.db` and `uploads/resumes/`).
2. Pull the branch and install: `git pull`, then `npm ci` in the repo root. `npm test` should pass.
3. Ollama: `ollama pull qwen2.5:3b`. Ollama must listen on `127.0.0.1` only: do **not** set `OLLAMA_HOST=0.0.0.0`.
   Check with `netstat -ano | findstr 11434`: the address must be `127.0.0.1:11434`.
4. Install `cloudflared` (no Cloudflare login is needed for a Quick Tunnel).

## A2. Generate the shared secret (once)

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

It must be 43–256 characters of `A–Z a–z 0–9 - _`; the server refuses weaker values. Put the **same value** in exactly
two places: the laptop's `.env` (A5) and the Pages secret `PROXY_SHARED_SECRET` (A4). Nowhere else — not in the client,
not in Git. To rotate it, generate a new one and update both places (then restart the backend and redeploy Pages).

## A3. Access application for the site

1. Cloudflare dashboard → **Zero Trust** (free plan). Note your team domain: `<team>.cloudflareaccess.com`.
2. Access → Applications → Add → **Self-hosted**. Hostnames: `<project>.pages.dev` **and** `*.<project>.pages.dev`
   (preview deployments).
3. Policy: Action **Allow**, Include **Emails** = your email address. Login method: One-time PIN or Google.
4. Copy the application's **Application Audience (AUD) tag** → Pages variable `CF_ACCESS_AUD`.

Note: the Quick Tunnel URL itself cannot be put behind Access. The shared secret is what protects it.

## A4. Pages project

1. Workers & Pages → Create → Pages → connect the Git repository and branch.
2. Build settings:
   - Framework preset: None
   - **Root directory: `/`** (the repo root — the `functions/` folder must be inside it)
   - **Build command:** `npm ci && npm run build`
   - **Build output directory:** `client/dist`
3. Variables (Production, and Preview if you use previews):
   - `NODE_VERSION` = `22` (anything ≥ 20.12)
   - `API_ORIGIN` = the current tunnel URL, e.g. `https://random-words.trycloudflare.com` (https, no path)
   - `CF_ACCESS_TEAM_DOMAIN` = `<team>.cloudflareaccess.com`
   - `CF_ACCESS_AUD` = the AUD tag from A3
   - `PROXY_SHARED_SECRET` = the secret from A2 — **type: Secret** (encrypted)
   - Leave `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` unset (Part B only).
4. If any value is missing or malformed, every `/api` request answers `503 PROXY_NOT_CONFIGURED` (fail closed).

Changing a variable only applies to **new deployments**: after editing `API_ORIGIN`, redeploy
(Deployments → latest → ⋯ → Retry deployment).

## A5. Laptop `.env` (repo root)

Edit your existing `.env`; do not replace it. Keep `TOKEN_ENCRYPTION_KEY` unchanged, otherwise saved Gmail tokens
become unreadable.

```
NODE_ENV=production
HOST=127.0.0.1
PORT=4000
CLIENT_ORIGIN=https://<project>.pages.dev
ALLOWED_HOSTS=<random-words>.trycloudflare.com
PROXY_SHARED_SECRET=<the secret from A2>
EMAIL_SENDING=disabled
GOOGLE_REDIRECT_URI=https://<project>.pages.dev/api/gmail/oauth/callback
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
TOKEN_ENCRYPTION_KEY=…   (unchanged)
AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen2.5:3b
```

- `ALLOWED_HOSTS` is the bare hostname: no `https://`, no port, no wildcard. It must match exactly.
- Leave `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` **empty on the laptop** in Part A. (If you set them, the backend
  requires an Access JWT as well as the secret, and a Quick Tunnel cannot provide one.)
- `EMAIL_SENDING=disabled` (also the default when `NODE_ENV=production`): Gmail can be connected and drafts approved,
  but every send stops with `503 EMAIL_SENDING_DISABLED` before Gmail is called; nothing is recorded as sent and the
  outreach stays approved. Set `EMAIL_SENDING=enabled` only when you have decided to send real email from the deployment.
- The server **refuses to start** with `NODE_ENV=production` (or with `ALLOWED_HOSTS` set) unless a valid secret (or the
  Part B Access settings) is present. In production there is no localhost bypass.

Local development is unchanged: without `NODE_ENV=production`, `ALLOWED_HOSTS` and `PROXY_SHARED_SECRET`, the app is
local-only and refuses anything arriving through Cloudflare. Keep a separate `.env` copy for each mode if you switch often.

## A6. Start (every time)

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

That is all that changes when the URL changes: **`ALLOWED_HOSTS` + backend restart, and `API_ORIGIN` + redeploy.**
The secret, Access, Google OAuth and `CLIENT_ORIGIN` stay the same. Restarting only the backend (not `cloudflared`)
keeps the URL.

Disable sleep while you want the site reachable. If `cloudflared` stops, the URL is gone and you repeat A6.

## A7. Gmail OAuth with a temporary tunnel URL

The tunnel URL never appears in the OAuth flow, so it never has to be registered with Google:

- The browser always talks to `https://<project>.pages.dev`. The "Connect Gmail" redirect asks Google to return to
  `GOOGLE_REDIRECT_URI` = `https://<project>.pages.dev/api/gmail/oauth/callback`, a stable URL.
- Google redirects your browser there; Access sees your login, the Function verifies it and forwards the callback
  through the tunnel with the secret; the backend then redirects to `CLIENT_ORIGIN/settings?gmail=connected`.
- The OAuth state check, the stored tokens and the scopes (`openid email gmail.send`) are unchanged.

In Google Cloud Console → APIs & Services → Credentials → your OAuth client (Web application), add the
**Authorized redirect URI** `https://<project>.pages.dev/api/gmail/oauth/callback` once. Keep the `localhost` one for
local development. Never add a `trycloudflare.com` URL. While the consent screen is in **Testing**, Google expires
refresh tokens after about 7 days: reconnect Gmail when that happens.

## A8. Verify (in this order)

1. On the laptop: `curl -i http://127.0.0.1:4000/api/health` → **401 `PROXY_AUTH_REQUIRED`** (no localhost bypass).
2. From anywhere: `curl -i https://<random-words>.trycloudflare.com/api/health` → **401 `PROXY_AUTH_REQUIRED`**.
   With a wrong `X-Proxy-Auth` header → **401 `PROXY_AUTH_DENIED`**. Never test with the real secret on the command line.
3. Signed out: `curl -i https://<project>.pages.dev/api/health` → a redirect to the Access login (or
   `401 ACCESS_REQUIRED` from the Function).
4. In a browser: open `https://<project>.pages.dev`, sign in, check Settings → AI is reachable and the dashboard loads.
5. Connect Gmail from Settings; you return to `…/settings?gmail=connected`. When you approve a draft, the send step says sending is turned off on this server.
6. Only if you decide to test real sending: set `EMAIL_SENDING=enabled`, restart, and send one email **to an address you
   own**. Set it back to `disabled` afterwards if you like.

## A9. Troubleshooting

| Symptom | Meaning |
| --- | --- |
| `503 PROXY_NOT_CONFIGURED` | A Pages variable is missing/invalid (A4), or the change wasn't redeployed. |
| `401 ACCESS_REQUIRED` from `/api` on the site | Not signed in, or Pages `CF_ACCESS_AUD` / team domain is wrong. |
| `502 PROXY_AUTH_REJECTED` | The backend refused the secret: the Pages and laptop `PROXY_SHARED_SECRET` differ. |
| `502 API_UNREACHABLE` | Laptop off/asleep, backend not running, tunnel stopped, or `API_ORIGIN` is an old tunnel URL. |
| `403 HOST_NOT_ALLOWED` | `ALLOWED_HOSTS` doesn't match the current tunnel hostname (A6 step 2). |
| `503 EMAIL_SENDING_DISABLED` | Expected while `EMAIL_SENDING=disabled`. Nothing was sent. |
| Backend exits at start | Read its message: weak/missing secret, bad `ALLOWED_HOSTS`, or half-set Access settings. |
| `cloudflared` won't start a Quick Tunnel | A `config.yml` in `%USERPROFILE%\.cloudflared\` may interfere; move it aside while using a Quick Tunnel. |
| `524` after ~100 s | Cloudflare's limit for one response. Draft in smaller batches; long people searches may hit it. |

## A10. Limitations of the Quick Tunnel

- Cloudflare offers Quick Tunnels for testing, with no uptime guarantee and request limits; it can drop at any time.
- The URL changes on every `cloudflared` start, so each restart needs the A6 steps (including a Pages redeploy).
- The tunnel URL is public. Anything without the secret is refused by Express, but requests still reach your laptop,
  are logged and count towards the rate limits. Keep the secret strong and private; rotate it if it may have leaked.
- The secret is a static bearer credential (unlike Part B's signed, expiring Access tokens). Anyone holding it, and
  the tunnel URL, can use the API. It lives only in Pages secrets and your `.env`.
- Real email sending is off by default in production and must be enabled explicitly.

---

# Part B: named tunnel + Access (migration)

Use this when you have a domain on Cloudflare. The backend then verifies a signed Cloudflare Access JWT on every
request instead of (or as well as) the shared secret, and the API hostname never changes.

```
Browser ──(Access: your login)──► https://app.<domain>  (Pages)
                                     └─ /api/*  → Pages Function (checks your login, adds a service token)
                                                    └─► https://api.<domain> (Access: service token only)
                                                          └─► cloudflared ──► http://127.0.0.1:4000 (Express)
```

## B1. Service token

Zero Trust → Access → **Service credentials → Service Tokens → Create service token**, name `pages-proxy`. Copy the
**Client ID** and **Client Secret** (shown once). They go only into Pages secrets.

## B2. Named tunnel (only port 4000)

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

## B3. Access applications

- **API (`api.<domain>`):** Self-hosted, policy Action **Service Auth**, Include **Service Token** = `pages-proxy`,
  nothing else. Its AUD tag → laptop `CF_ACCESS_AUD`.
- **Site:** add `app.<domain>` to the site application from A3 (keep the `pages.dev` hostnames). Its AUD tag stays the
  Pages `CF_ACCESS_AUD`.

## B4. Pages variables

- `API_ORIGIN` = `https://api.<domain>`; custom domain `app.<domain>` on the project.
- `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` = the service token — **type: Secret**.
- `PROXY_SHARED_SECRET`: keep it to require both credentials, or remove it (on both sides) for Access only.

## B5. Laptop `.env` changes

```
CLIENT_ORIGIN=https://app.<domain>
ALLOWED_HOSTS=api.<domain>
CF_ACCESS_TEAM_DOMAIN=<team>.cloudflareaccess.com
CF_ACCESS_AUD=<AUD tag of the API application>
GOOGLE_REDIRECT_URI=https://app.<domain>/api/gmail/oauth/callback
```

When both `PROXY_SHARED_SECRET` and the `CF_ACCESS_*` settings are set, the backend requires **both** on every request.
Add the new redirect URI in Google Cloud Console and reconnect Gmail.

## B6. Verify

1. `curl -i http://127.0.0.1:4000/api/health` on the laptop → **401** (`ACCESS_REQUIRED` or `PROXY_AUTH_REQUIRED`).
2. Signed out: `curl -i https://api.<domain>/api/health` → a redirect to `<team>.cloudflareaccess.com`.
3. Browser: sign in at `https://app.<domain>`, check the dashboard and Gmail as in A8.

Extra troubleshooting for Part B:

| Symptom | Meaning |
| --- | --- |
| `502 ACCESS_PROXY_UNAUTHORIZED` | The API's Access app rejected the service token (wrong ID/secret, expired, or policy). |
| `401 ACCESS_DENIED` from the API | Laptop `CF_ACCESS_AUD` doesn't match the API application, or clock skew > 60 s. |
| `503 ACCESS_UNAVAILABLE` | The backend couldn't fetch Access signing keys (laptop offline from Cloudflare). |
