# Job Outreach Agent

A personal, local-first AI job-search assistant. It parses job postings, finds relevant public contacts, drafts outreach messages that are grounded in your real profile, sends emails through Gmail only after you approve them, and tracks applications and follow-ups.

> Personal tool, not a bulk mailer. Emails are never sent without your explicit approval, LinkedIn is manual-assist only, and contact data is never made up.

## Stack
React 19 + Vite + Tailwind v4 · Express 5 · SQLite (better-sqlite3) + Knex · Zod · Gemini API (behind a provider interface)

## Requirements
- Node.js 22 LTS (20.12+ also works). On Windows, use an LTS release so better-sqlite3 can install a prebuilt binary.
- npm 10+

## Setup

```bash
npm install
```

```bash
cp .env.example .env
```

Windows PowerShell: `Copy-Item .env.example .env`.

Generate an encryption key and paste it into `TOKEN_ENCRYPTION_KEY` in `.env`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Run (development)

```bash
npm run dev
```

- UI: http://localhost:5173
- API: http://127.0.0.1:4000/api (bound to localhost only)

Database migrations run automatically when the server starts. The SQLite file lives at `server/data/app.db`.

## Other scripts

| Command | What it does |
|---|---|
| `npm test` | Server API/DB tests (in-memory SQLite) and client tests |
| `npm run migrate` | Apply migrations |
| `npm run migrate:rollback` | Roll back the last batch |
| `npm run build` | Production build of the client |

## Configuration
All configuration is in `.env` (see `.env.example`). It is validated at startup, and the server refuses to start with a clear message if a value is invalid. Secrets are never sent to the frontend; the Settings page only shows whether each integration is configured.

## Security model (local app)
- The API listens on `127.0.0.1` only.
- Requests with a non-local `Host` header are rejected (DNS-rebinding protection).
- Every write request must include `X-Requested-With: job-agent` (CSRF protection), plus strict CORS, Helmet and rate limiting.
- OAuth refresh tokens are encrypted with AES-256-GCM.

## Project status
See [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) for milestones, architecture decisions and current state.
