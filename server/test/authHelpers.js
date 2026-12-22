import crypto from 'node:crypto';
import request from 'supertest';
import { hashPassword, parsePasswordHash } from '../src/auth/password.js';

/** Test-only sign-in settings. N = 2^14 keeps tests fast; production hashes use 2^17. */
export const TEST_PASSWORD = 'correct horse battery staple';
export const TEST_HASH = await hashPassword(TEST_PASSWORD, { logN: 14 });
export const TEST_SESSION_SECRET = crypto.randomBytes(32).toString('base64url');
export const TEST_AUTH = Object.freeze({ passwordHash: parsePasswordHash(TEST_HASH), sessionSecret: TEST_SESSION_SECRET, ttlMs: 7 * 24 * 3_600_000 });
export const PAGES_ORIGIN = 'https://job-agent.pages.dev';

/** Pull "name=value" for a cookie out of a response's Set-Cookie headers. */
export function cookieFrom(res, name) {
  const all = [].concat(res.headers['set-cookie'] || []);
  const line = all.find((c) => c.startsWith(`${name}=`));
  return line ? line.split(';')[0] : null;
}

/**
 * Sign in against an app (supertest). `headers` are added to every request (e.g. Host, X-Proxy-Auth).
 * Returns { cookie, csrfToken, res, get, post, ... } where the helpers send the session and, for writes, the CSRF token.
 */
export async function signIn(app, { headers = {}, origin = PAGES_ORIGIN, cookieName = '__Host-jsa_session', password = TEST_PASSWORD } = {}) {
  const res = await request(app).post('/api/auth/login').set(headers).set('X-Requested-With', 'job-agent').set('Origin', origin).send({ password });
  const cookie = cookieFrom(res, cookieName);
  const csrfToken = res.body?.csrfToken;
  const base = (method, url) => request(app)[method](url).set(headers).set('Cookie', cookie || '');
  const write = (method) => (url) => base(method, url).set('X-Requested-With', 'job-agent').set('Origin', origin).set('X-CSRF-Token', csrfToken || '');
  return { res, cookie, csrfToken, get: (url) => base('get', url), post: write('post'), patch: write('patch'), put: write('put'), delete: write('delete') };
}
