import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, '../..');
const REPO_ROOT = path.resolve(SERVER_ROOT, '..');

// Load .env from repo root (then server/) using Node's built-in loader. Existing env vars win.
for (const p of [path.join(REPO_ROOT, '.env'), path.join(SERVER_ROOT, '.env')]) {
  if (fs.existsSync(p)) process.loadEnvFile(p);
}

const optional = z.string().trim().optional().transform((v) => (v ? v : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(4000),
  CLIENT_ORIGIN: z.string().url().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_FILE: z.string().default('data/app.db'),
  UPLOAD_DIR: z.string().default('data/uploads'),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be 64 hex characters (32 bytes)')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  AI_PROVIDER: z.enum(['gemini', 'mock']).default('gemini'),
  GEMINI_API_KEY: optional,
  GEMINI_MODEL: z.string().default('gemini-flash-latest'),
  GITHUB_TOKEN: optional,
  GOOGLE_CLIENT_ID: optional,
  GOOGLE_CLIENT_SECRET: optional,
  GOOGLE_REDIRECT_URI: z.string().url().default('http://localhost:4000/api/gmail/oauth/callback'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

export const env = Object.freeze({
  ...parsed.data,
  DATABASE_PATH:
    parsed.data.DATABASE_FILE === ':memory:'
      ? ':memory:'
      : path.resolve(SERVER_ROOT, parsed.data.DATABASE_FILE),
  UPLOAD_PATH: path.resolve(SERVER_ROOT, parsed.data.UPLOAD_DIR),
  isTest: parsed.data.NODE_ENV === 'test',
  isDev: parsed.data.NODE_ENV === 'development',
});

/** Which optional integrations are configured (never exposes secret values). */
export function integrationStatus() {
  return {
    ai: { provider: env.AI_PROVIDER, configured: env.AI_PROVIDER === 'mock' || !!env.GEMINI_API_KEY, model: env.GEMINI_MODEL },
    github: { tokenConfigured: !!env.GITHUB_TOKEN },
    google: { configured: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) },
    encryption: { configured: !!env.TOKEN_ENCRYPTION_KEY },
  };
}
