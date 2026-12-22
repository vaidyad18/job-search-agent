import crypto from 'node:crypto';
import { promisify } from 'node:util';

/**
 * Single-user password hashing with Node's built-in scrypt (no dependencies).
 *
 * Stored format (APP_PASSWORD_HASH in .env — the password itself is never stored):
 *   scrypt:<log2 N>:<r>:<p>:<salt, base64url>:<derived key, base64url>
 * e.g. scrypt:17:8:1:… (N = 2^17, r = 8, p = 1: the OWASP-recommended scrypt setting, ~128 MiB, a few hundred ms).
 * Characters are limited to A–Z a–z 0–9 - _ : so the value needs no quoting in .env.
 */
const scrypt = promisify(crypto.scrypt);
const HASH_RE = /^scrypt:(\d{1,2}):(\d{1,2}):(\d):([A-Za-z0-9_-]{22,128}):([A-Za-z0-9_-]{43,128})$/;
export const DEFAULT_LOG_N = 17;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 1024;
const KEY_LEN = 32;

const maxmem = (n, r) => 128 * n * r * 2 + 16 * 1024 * 1024;

/**
 * Parse APP_PASSWORD_HASH; null when unset. Throws on anything malformed or weaker than N = 2^14, r = 8, a 16-byte salt
 * and a 32-byte key. Never echoes the value.
 */
export function parsePasswordHash(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  const m = HASH_RE.exec(s);
  const bad = () => new Error('APP_PASSWORD_HASH is malformed. Generate it with: npm run auth:hash-password -w server');
  if (!m) throw bad();
  const [logN, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const salt = Buffer.from(m[4], 'base64url');
  const key = Buffer.from(m[5], 'base64url');
  if (logN < 14 || logN > 20 || r < 8 || r > 32 || p < 1 || p > 4 || salt.length < 16 || key.length < 32) throw bad();
  return Object.freeze({ logN, r, p, salt, key, encoded: s });
}

/** Hash a password with a fresh random salt. */
export async function hashPassword(password, { logN = DEFAULT_LOG_N, r = 8, p = 1 } = {}) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) throw new Error(`The password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  if (password.length > MAX_PASSWORD_LENGTH) throw new Error(`The password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  const salt = crypto.randomBytes(16);
  const N = 2 ** logN;
  const key = await scrypt(password.normalize('NFC'), salt, KEY_LEN, { N, r, p, maxmem: maxmem(N, r) });
  return `scrypt:${logN}:${r}:${p}:${salt.toString('base64url')}:${key.toString('base64url')}`;
}

/** Constant-time check of a password against a parsed hash. Always runs scrypt, even for empty input. */
export async function verifyPassword(password, parsed) {
  if (!parsed) return false;
  const candidate = typeof password === 'string' && password.length <= MAX_PASSWORD_LENGTH ? password.normalize('NFC') : '';
  const N = 2 ** parsed.logN;
  const derived = await scrypt(candidate, parsed.salt, parsed.key.length, { N, r: parsed.r, p: parsed.p, maxmem: maxmem(N, parsed.r) });
  const ok = crypto.timingSafeEqual(derived, parsed.key);
  return ok && candidate.length > 0;
}
