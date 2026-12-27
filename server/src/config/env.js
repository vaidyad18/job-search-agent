import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { accessRequired, parseAccessConfig, parseAllowedHosts, parseProxySecret, parseSessionSecret } from './deployment.js';
import { parsePasswordHash } from '../auth/password.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, '../..');
const REPO_ROOT = path.resolve(SERVER_ROOT, '..');

// Load .env from repo root (then server/) using Node's built-in loader. Existing env vars win.
for (const p of [path.join(REPO_ROOT, '.env'), path.join(SERVER_ROOT, '.env')]) {
  if (fs.existsSync(p)) process.loadEnvFile(p);
}

export const SEARCH_PROVIDERS = ['none', 'tavily', 'serper', 'brave'];
/** A blank value, or the removed google_cse provider, means "no search provider". */
export const searchProviderFrom = (value) => (value === 'google_cse' || value === '' ? 'none' : value);

const optional = z.string().trim().optional().transform((v) => (v ? v : undefined));

/**
 * R1.3: where the database and uploads live. Without DATA_DIR: DATABASE_FILE (default data/app.db) and UPLOAD_DIR
 * (default data/uploads), relative to server/, exactly as before. With DATA_DIR: both default to inside it (app.db,
 * uploads), relative values are taken inside it, and a path outside it is refused, so nothing persistent can end up on
 * a container's temporary filesystem by mistake. Sessions and backups sit next to the database, so inside DATA_DIR too.
 */
export function resolveDataPaths({ dataDir, databaseFile, uploadDir, serverRoot }) {
  if (!dataDir) {
    const db = databaseFile ?? 'data/app.db';
    return { dataDir: null, databasePath: db === ':memory:' ? ':memory:' : path.resolve(serverRoot, db), uploadPath: path.resolve(serverRoot, uploadDir ?? 'data/uploads') };
  }
  const base = path.resolve(serverRoot, dataDir);
  const inside = (p, name) => {
    const full = path.resolve(base, p);
    const rel = path.relative(base, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${name} must be inside DATA_DIR (${base})`);
    return full;
  };
  const db = databaseFile ?? 'app.db';
  return { dataDir: base, databasePath: db === ':memory:' ? ':memory:' : inside(db, 'DATABASE_FILE'), uploadPath: inside(uploadDir ?? 'uploads', 'UPLOAD_DIR') };
}
// An empty value in .env for these keys (e.g. `OLLAMA_NUM_CTX=`) means "use the default".
const BLANK_MEANS_DEFAULT = ['BROWSER_RENDERING', 'BROWSER_EXECUTABLE_PATH', 'BROWSER_RENDER_TIMEOUT_MS', 'BROWSER_IDLE_CLOSE_MS', 'AI_FALLBACK', 'OLLAMA_BASE_URL', 'OLLAMA_MODEL', 'OLLAMA_EMBED_MODEL', 'OLLAMA_NUM_CTX', 'OLLAMA_MAX_CTX', 'OLLAMA_NUM_PREDICT', 'OLLAMA_KEEP_ALIVE', 'OLLAMA_TIMEOUT_MS', 'ALLOWED_HOSTS', 'CF_ACCESS_TEAM_DOMAIN', 'CF_ACCESS_AUD', 'PROXY_SHARED_SECRET', 'EMAIL_SENDING', 'APP_PASSWORD_HASH', 'SESSION_SECRET', 'SESSION_TTL_HOURS', 'TASK_RUNNER', 'TASK_POLL_INTERVAL_MS'];

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(4000),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // R1.3: DATA_DIR (e.g. /data, a persistent volume) holds everything that must survive a restart: the database (and its
  // WAL files), uploads, sessions.json and migration backups. Unset: the local defaults below, as before.
  DATA_DIR: optional,
  DATABASE_FILE: optional,
  UPLOAD_DIR: optional,
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters (32 bytes)')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  // `none` (R1.3): AI is turned off; nothing is contacted. For a cloud backend, which can't reach Ollama on your laptop.
  AI_PROVIDER: z.enum(['ollama', 'gemini', 'mock', 'none']).default('ollama'),
  // Optional cloud fallback, used only if the primary is unavailable AND the user enabled ai_data_consent.
  AI_FALLBACK: z.enum(['none', 'gemini']).default('none'),
  OLLAMA_BASE_URL: z.string().url().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().trim().min(1).default('qwen2.5:3b'),
  OLLAMA_EMBED_MODEL: z.string().trim().min(1).default('nomic-embed-text'),
  OLLAMA_NUM_CTX: z.coerce.number().int().min(1024).max(131072).default(4096),
  OLLAMA_MAX_CTX: z.coerce.number().int().min(1024).max(131072).default(8192),
  OLLAMA_NUM_PREDICT: z.coerce.number().int().min(128).max(32768).default(2048),
  OLLAMA_KEEP_ALIVE: z.string().trim().default('5m'),
  OLLAMA_TIMEOUT_MS: z.coerce.number().int().min(5000).max(1_800_000).default(180_000),
  // Reasoning models only: "false" turns thinking off (faster, shorter). Leave empty for the model default.
  OLLAMA_THINK: z
    .enum(['true', 'false', ''])
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
  GEMINI_API_KEY: optional,
  GEMINI_MODEL: z.string().default('gemini-flash-latest'),
  GITHUB_TOKEN: optional,
  // Google Custom Search was removed in M7.1 (closed to new customers; web search ends 1 Jan 2027). An old
  // SEARCH_PROVIDER=google_cse is read as "none" (see SEARCH_PROVIDER_REMOVED) so the server still starts.
  SEARCH_PROVIDER: z.string().trim().default('none').transform(searchProviderFrom).pipe(z.enum(SEARCH_PROVIDERS)),
  TAVILY_API_KEY: optional,
  SERPER_API_KEY: optional,
  BRAVE_SEARCH_API_KEY: optional,
  SEARCH_MAX_QUERIES: z.coerce.number().int().min(1).max(40).default(12),
  EMAIL_SEARCH_MAX_QUERIES: z.coerce.number().int().min(0).max(60).default(16),
  EMAIL_SEARCH_MAX_CONTACTS: z.coerce.number().int().min(0).max(40).default(12),
  HUNTER_API_KEY: optional,
  TOMBA_API_KEY: optional,
  TOMBA_API_SECRET: optional,
  /** Tomba's Free plan lists no verifications: "on" only if your plan includes them. */
  TOMBA_VERIFICATION: z.enum(['on', 'off']).default('off'),
  // Headless-browser fallback for job pages that only render with JavaScript (see services/jobs/browserRender.js).
  // "auto": used only when static extraction finds no usable job details. "off": never. Tests default to "off".
  BROWSER_RENDERING: z.enum(['auto', 'off']).optional(),
  // Optional path to a Chromium/Chrome binary; otherwise the browser installed by `npx playwright-core install` is used.
  BROWSER_EXECUTABLE_PATH: optional,
  BROWSER_RENDER_TIMEOUT_MS: z.coerce.number().int().min(5000).max(120_000).default(25_000),
  BROWSER_IDLE_CLOSE_MS: z.coerce.number().int().min(0).max(600_000).default(60_000),
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  GOOGLE_REDIRECT_URI: z.string().url().default('http://localhost:4000/api/gmail/oauth/callback'),
  // Cloudflare Tunnel + Access (see config/deployment.js and docs/DEPLOYMENT.md). Unset = local-only.
  ALLOWED_HOSTS: optional,
  CF_ACCESS_TEAM_DOMAIN: optional,
  CF_ACCESS_AUD: optional,
  // Quick Tunnel: secret shared with the Pages Function (never sent to browsers). See docs/DEPLOYMENT.md.
  PROXY_SHARED_SECRET: optional,
  // Single-user sign-in (see docs/DEPLOYMENT.md). Generate with npm run auth:hash-password / auth:secret -w server.
  APP_PASSWORD_HASH: optional,
  SESSION_SECRET: optional,
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  // Background task runner (src/tasks). "off" stops it from starting with the server; tasks stay queued.
  TASK_RUNNER: z.enum(['on', 'off']).default('on'),
  TASK_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(300_000).default(5_000),
  // Real email sending through Gmail. Off unless set to exactly "enabled", in every environment (see emailSendingEnabledFrom).
  EMAIL_SENDING: z.enum(['enabled', 'disabled']).optional(),
});

const parsed = schema
  .refine((e) => e.OLLAMA_MAX_CTX >= e.OLLAMA_NUM_CTX, { path: ['OLLAMA_MAX_CTX'], message: 'must be >= OLLAMA_NUM_CTX' })
  .refine((e) => e.OLLAMA_NUM_PREDICT < e.OLLAMA_MAX_CTX, { path: ['OLLAMA_NUM_PREDICT'], message: 'must be smaller than OLLAMA_MAX_CTX' })
  .safeParse(Object.fromEntries(Object.entries(process.env).filter(([k, v]) => !(BLANK_MEANS_DEFAULT.includes(k) && String(v).trim() === ''))));
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

// Deployment mode. Fail closed: production, or any non-local host, requires BOTH the password sign-in and a proxy
// credential (PROXY_SHARED_SECRET for the Quick Tunnel, and/or Cloudflare Access for a named tunnel).
let ALLOWED_HOST_LIST;
let ACCESS;
let PROXY_SECRET;
let AUTH = null;
try {
  ALLOWED_HOST_LIST = parseAllowedHosts(parsed.data.ALLOWED_HOSTS);
  ACCESS = parseAccessConfig({ teamDomain: parsed.data.CF_ACCESS_TEAM_DOMAIN, aud: parsed.data.CF_ACCESS_AUD });
  PROXY_SECRET = parseProxySecret(parsed.data.PROXY_SHARED_SECRET);
  const passwordHash = parsePasswordHash(parsed.data.APP_PASSWORD_HASH);
  const sessionSecret = parseSessionSecret(parsed.data.SESSION_SECRET, PROXY_SECRET);
  if (!!passwordHash !== !!sessionSecret) throw new Error('APP_PASSWORD_HASH and SESSION_SECRET must be set together');
  if (passwordHash) AUTH = Object.freeze({ passwordHash, sessionSecret, ttlMs: parsed.data.SESSION_TTL_HOURS * 3_600_000 });
  const production = parsed.data.NODE_ENV === 'production';
  if (accessRequired({ production, allowedHosts: ALLOWED_HOST_LIST })) {
    const why = production ? 'NODE_ENV=production' : 'ALLOWED_HOSTS (the API is reachable beyond localhost)';
    if (!AUTH) throw new Error(`${why} requires sign-in: set APP_PASSWORD_HASH and SESSION_SECRET. The server will not start without them`);
    if (!ACCESS && !PROXY_SECRET) throw new Error(`${why} requires a proxy credential: set PROXY_SHARED_SECRET (Quick Tunnel) and/or CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD (named tunnel). The server will not start without it`);
  }
} catch (err) {
  console.error(`Invalid environment configuration:\n  - ${err.message}`);
  process.exit(1);
}

/**
 * EMAIL_SENDING: real email leaves the app only when this is explicitly "enabled". Unset, blank or "disabled" means off,
 * in every environment (development, test and production alike).
 */
export const emailSendingEnabledFrom = (value) => value === 'enabled';

// The raw values are dropped from `env`: only the parsed forms below are kept.
let DATA_PATHS;
try {
  DATA_PATHS = resolveDataPaths({ dataDir: parsed.data.DATA_DIR, databaseFile: parsed.data.DATABASE_FILE, uploadDir: parsed.data.UPLOAD_DIR, serverRoot: SERVER_ROOT });
} catch (err) {
  console.error(`Invalid environment configuration:\n  - ${err.message}`);
  process.exit(1);
}

const { APP_PASSWORD_HASH: _hash, SESSION_SECRET: _sessionSecret, ...publicData } = parsed.data;
export const env = Object.freeze({
  ...publicData,
  AUTH,
  ALLOWED_HOST_LIST: Object.freeze(ALLOWED_HOST_LIST),
  ACCESS,
  PROXY_SECRET,
  EMAIL_SENDING_ENABLED: emailSendingEnabledFrom(parsed.data.EMAIL_SENDING),
  /** Set when .env still names a removed search provider (google_cse): search is then off and a warning is logged. */
  SEARCH_PROVIDER_REMOVED: process.env.SEARCH_PROVIDER?.trim() === 'google_cse' ? 'google_cse' : null,
  DATA_PATH: DATA_PATHS.dataDir,
  DATABASE_PATH: DATA_PATHS.databasePath,
  UPLOAD_PATH: DATA_PATHS.uploadPath,
  isTest: parsed.data.NODE_ENV === 'test',
  BROWSER_RENDERING: parsed.data.BROWSER_RENDERING ?? (parsed.data.NODE_ENV === 'test' ? 'off' : 'auto'),
  isDev: parsed.data.NODE_ENV === 'development',
});

/** Which optional integrations are configured (never exposes secret values). */
export function integrationStatus() {
  return {
    ai: {
      provider: env.AI_PROVIDER,
      configured: env.AI_PROVIDER === 'gemini' ? !!env.GEMINI_API_KEY : true,
      model: { ollama: env.OLLAMA_MODEL, gemini: env.GEMINI_MODEL, mock: 'mock', none: 'turned off' }[env.AI_PROVIDER],
      fallback: env.AI_FALLBACK,
    },
    github: { tokenConfigured: !!env.GITHUB_TOKEN },
    search: { provider: env.SEARCH_PROVIDER, configured: searchConfigured(), removed_provider: env.SEARCH_PROVIDER_REMOVED },
    hunter: { configured: !!env.HUNTER_API_KEY },
    tomba: { configured: !!(env.TOMBA_API_KEY && env.TOMBA_API_SECRET) },
    google: { configured: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) },
    encryption: { configured: !!env.TOKEN_ENCRYPTION_KEY },
  };
}

export function searchConfigured() {
  return (
    { tavily: !!env.TAVILY_API_KEY, serper: !!env.SERPER_API_KEY, brave: !!env.BRAVE_SEARCH_API_KEY }[env.SEARCH_PROVIDER] || false
  );
}
