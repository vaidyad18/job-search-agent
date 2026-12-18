import { describe, it, expect, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { hashPassword, parsePasswordHash, verifyPassword } from '../src/auth/password.js';
import { createSessionStore } from '../src/auth/sessionStore.js';
import { parseSessionSecret } from '../src/config/deployment.js';
import { TEST_AUTH, TEST_HASH, TEST_PASSWORD, TEST_SESSION_SECRET, cookieFrom, signIn } from './authHelpers.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCAL_ORIGIN = 'http://localhost:5173';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsa-auth-'));
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

/** Password sign-in on a non-production app (local use with a password set): cookie "jsa_session", not Secure. */
const localAuthApp = (opts = {}) => createApp({ auth: TEST_AUTH, clientOrigin: LOCAL_ORIGIN, ...opts });
const login = (app, body = { password: TEST_PASSWORD }, { origin = LOCAL_ORIGIN, cookie } = {}) => {
  const r = request(app).post('/api/auth/login').set('X-Requested-With', 'job-agent');
  if (origin) r.set('Origin', origin);
  if (cookie) r.set('Cookie', cookie);
  return r.send(body);
};

describe('password hashing (scrypt)', () => {
  it('hashes with a random salt and verifies only the right password', async () => {
    const a = await hashPassword(TEST_PASSWORD, { logN: 14 });
    const b = await hashPassword(TEST_PASSWORD, { logN: 14 });
    expect(a).not.toBe(b); // different salt each time
    expect(a).toMatch(/^scrypt:14:8:1:[A-Za-z0-9_-]{22}:[A-Za-z0-9_-]{43}$/);
    expect(a).not.toContain(TEST_PASSWORD);
    const parsed = parsePasswordHash(a);
    expect(await verifyPassword(TEST_PASSWORD, parsed)).toBe(true);
    for (const wrong of ['', 'correct horse battery stapl', `${TEST_PASSWORD} `, TEST_PASSWORD.toUpperCase(), null, undefined, 42, 'x'.repeat(5000)]) {
      expect(await verifyPassword(wrong, parsed)).toBe(false);
    }
    expect(await verifyPassword(TEST_PASSWORD, null)).toBe(false);
  });

  it('defaults to N = 2^17 and refuses short passwords', async () => {
    expect(await hashPassword('a much longer passphrase')).toMatch(/^scrypt:17:8:1:/);
    await expect(hashPassword('short')).rejects.toThrow(/at least 12/);
  });

  it('rejects malformed or weak hash settings without echoing the value', () => {
    expect(parsePasswordHash('')).toBe(null);
    const [, , , , salt, key] = TEST_HASH.split(':');
    for (const bad of ['plaintext-password', `scrypt:10:8:1:${salt}:${key}`, `scrypt:14:1:1:${salt}:${key}`, `scrypt:14:8:1:abc:${key}`, `scrypt:14:8:1:${salt}:short`, `bcrypt:14:8:1:${salt}:${key}`, `${TEST_HASH}$`]) {
      expect(() => parsePasswordHash(bad)).toThrow(/APP_PASSWORD_HASH is malformed/);
      try {
        parsePasswordHash(bad);
      } catch (e) {
        expect(e.message).not.toContain(bad);
      }
    }
  });

  it('requires a strong session secret, different from the proxy secret', () => {
    expect(parseSessionSecret('')).toBe(null);
    expect(parseSessionSecret(TEST_SESSION_SECRET)).toBe(TEST_SESSION_SECRET);
    expect(() => parseSessionSecret('short')).toThrow(/SESSION_SECRET/);
    expect(() => parseSessionSecret('a'.repeat(64))).toThrow(/SESSION_SECRET/);
    expect(() => parseSessionSecret(TEST_SESSION_SECRET, TEST_SESSION_SECRET)).toThrow(/different from PROXY_SHARED_SECRET/);
  });
});

describe('session store', () => {
  const secret = crypto.randomBytes(32).toString('base64url');
  const store = (opts = {}) => createSessionStore({ secret, passwordFingerprintSource: TEST_HASH, ttlMs: 60_000, ...opts });

  it('issues random, signed tokens and finds them again', () => {
    const s = store();
    const a = s.create();
    const b = s.create();
    expect(a.token).not.toBe(b.token);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    expect(a.csrfToken).not.toBe(b.csrfToken);
    expect(s.get(a.token)).toMatchObject({ csrfToken: a.csrfToken });
  });

  it('rejects tampered tokens: changed id, changed signature, swapped halves, garbage', () => {
    const s = store();
    const { token } = s.create();
    const [id, sig] = token.split('.');
    const flip = (str) => (str[0] === 'A' ? 'B' : 'A') + str.slice(1);
    for (const bad of [`${flip(id)}.${sig}`, `${id}.${flip(sig)}`, `${sig}.${id}`, `${id}.`, id, '', 'x'.repeat(87), `${id}.${sig}x`, null]) expect(s.get(bad)).toBe(null);
  });

  it('a token signed with another secret is refused (changing SESSION_SECRET signs everyone out)', () => {
    const s = store();
    const { token } = s.create();
    expect(store({ secret: crypto.randomBytes(32).toString('base64url') }).get(token)).toBe(null);
  });

  it('expires sessions and forgets them', () => {
    let t = 1_000_000;
    const s = store({ now: () => t });
    const { token } = s.create();
    t += 59_999;
    expect(s.get(token)).not.toBe(null);
    t += 1;
    expect(s.get(token)).toBe(null);
    expect(s.size()).toBe(0);
  });

  it('persists across restarts in a file holding only hashes; a password change invalidates saved sessions', () => {
    const file = path.join(tmpDir, 'sessions.json');
    const s1 = store({ file });
    const { token } = s1.create();
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain(token.split('.')[0]); // the usable id is never written
    expect(raw).not.toContain(secret);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(store({ file }).get(token)).not.toBe(null); // "restart"
    expect(store({ file, passwordFingerprintSource: 'scrypt:other' }).get(token)).toBe(null);
  });

  it('an unwritable session file never blocks sign-in', () => {
    const errors = [];
    const blocker = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(blocker, 'x');
    const s = store({ file: path.join(blocker, 'sessions.json'), onSaveError: (e) => errors.push(e.code) });
    const { token } = s.create();
    expect(s.get(token)).not.toBe(null);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('keeps at most 20 sessions, dropping the oldest', () => {
    let t = 0;
    const s = store({ now: () => ++t });
    const first = s.create();
    for (let i = 0; i < 20; i++) s.create();
    expect(s.size()).toBe(20);
    expect(s.get(first.token)).toBe(null);
  });

  it('checks CSRF tokens in constant time and only for the right session', () => {
    const s = store();
    const a = s.get(s.create().token);
    const b = s.get(s.create().token);
    expect(s.checkCsrf(a, a.csrfToken)).toBe(true);
    expect(s.checkCsrf(a, b.csrfToken)).toBe(false);
    expect(s.checkCsrf(a, undefined)).toBe(false);
    expect(s.checkCsrf(a, `${a.csrfToken}x`)).toBe(false);
    expect(s.checkCsrf(null, a.csrfToken)).toBe(false);
  });
});

describe('sign-in API', () => {
  it('correct password → session cookie (HttpOnly, SameSite=Lax, Path=/, no Domain; Secure only behind HTTPS)', async () => {
    const r = await login(localAuthApp());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ required: true, authenticated: true });
    expect(r.body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const set = r.headers['set-cookie'][0];
    expect(set).toMatch(/^jsa_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604800; Expires=/);
    expect(set).not.toMatch(/Secure|Domain/i);
    // Exposed through a tunnel (ALLOWED_HOSTS) or in production: __Host- prefix and Secure.
    const proxySecret = crypto.randomBytes(32).toString('base64url');
    const pub = createApp({ auth: TEST_AUTH, clientOrigin: 'https://p.pages.dev', allowedHosts: ['q.trycloudflare.com'], proxySecret });
    const s = await signIn(pub, { headers: { Host: 'q.trycloudflare.com', 'X-Proxy-Auth': proxySecret }, origin: 'https://p.pages.dev' });
    expect(s.res.headers['set-cookie'][0]).toMatch(/^__Host-jsa_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=604800; Expires=/);
    expect(s.res.headers['set-cookie'][0]).not.toMatch(/Domain/i);
  });

  it('incorrect, missing or malformed password → the same generic 401, no cookie', async () => {
    const app = localAuthApp({ loginLimit: { perClient: 50, global: 50 } });
    for (const body of [{ password: 'wrong password!!' }, {}, { password: '' }, { password: 123 }, { password: ['x'] }, { password: 'x'.repeat(2000) }, { pass: TEST_PASSWORD }]) {
      const r = await login(app, body);
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: { code: 'LOGIN_FAILED', message: 'Incorrect password' } });
      expect(r.headers['set-cookie']).toBeUndefined();
    }
  });

  it('rotates the session on login: the previous cookie stops working', async () => {
    const app = localAuthApp();
    const first = await login(app);
    const c1 = cookieFrom(first, 'jsa_session');
    const second = await login(app, undefined, { cookie: c1 });
    const c2 = cookieFrom(second, 'jsa_session');
    expect(c2).not.toBe(c1);
    expect(second.body.csrfToken).not.toBe(first.body.csrfToken);
    expect((await request(app).get('/api/health').set('Cookie', c1)).status).toBe(401);
    expect((await request(app).get('/api/health').set('Cookie', c2)).status).toBe(200);
  });

  it('missing, tampered or unknown session → 401 AUTH_REQUIRED, and a bad cookie is cleared', async () => {
    const app = localAuthApp();
    const good = cookieFrom(await login(app), 'jsa_session');
    const value = good.split('=')[1];
    for (const cookie of [null, 'jsa_session=', `jsa_session=${value.slice(0, -1)}A`, `jsa_session=${crypto.randomBytes(32).toString('base64url')}.${crypto.randomBytes(32).toString('base64url')}`, `other=${value}`, `__Host-jsa_session=${value}`]) {
      const r = request(app).get('/api/profile');
      if (cookie) r.set('Cookie', cookie);
      const res = await r;
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('AUTH_REQUIRED');
    }
    const tampered = await request(app).get('/api/profile').set('Cookie', `jsa_session=${value.slice(0, -1)}A`);
    expect(tampered.headers['set-cookie'][0]).toMatch(/^jsa_session=; .*Max-Age=0/);
  });

  it('expired sessions are refused and the session check reports signed out', async () => {
    let t = Date.now();
    const app = localAuthApp({ auth: { ...TEST_AUTH, ttlMs: 60 * 60_000 }, now: () => t });
    const r = await login(app);
    const cookie = cookieFrom(r, 'jsa_session');
    expect(r.headers['set-cookie'][0]).toMatch(/Max-Age=3600/);
    expect((await request(app).get('/api/health').set('Cookie', cookie)).status).toBe(200);
    t += 60 * 60_000 + 1;
    const after = await request(app).get('/api/health').set('Cookie', cookie);
    expect(after.status).toBe(401);
    expect((await request(app).get('/api/auth/session').set('Cookie', cookie)).body).toEqual({ required: true, authenticated: false });
  });

  it('logout needs the CSRF token, invalidates the session and clears the cookie', async () => {
    const app = localAuthApp();
    const r = await login(app);
    const cookie = cookieFrom(r, 'jsa_session');
    const noToken = await request(app).post('/api/auth/logout').set('X-Requested-With', 'job-agent').set('Origin', LOCAL_ORIGIN).set('Cookie', cookie);
    expect(noToken.status).toBe(403);
    expect((await request(app).get('/api/health').set('Cookie', cookie)).status).toBe(200); // still signed in
    const out = await request(app).post('/api/auth/logout').set('X-Requested-With', 'job-agent').set('Origin', LOCAL_ORIGIN).set('Cookie', cookie).set('X-CSRF-Token', r.body.csrfToken);
    expect(out.status).toBe(204);
    expect(out.headers['set-cookie'][0]).toBe('jsa_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    expect((await request(app).get('/api/health').set('Cookie', cookie)).status).toBe(401);
    // Logging out again (no session) is harmless.
    expect((await request(app).post('/api/auth/logout').set('X-Requested-With', 'job-agent').set('Origin', LOCAL_ORIGIN)).status).toBe(204);
  });

  it('protects every API area: profile, resumes, contacts, jobs, outreach, Gmail, dashboard, settings and the rest', async () => {
    const app = localAuthApp();
    const reads = ['/api/health', '/api/integrations/status', '/api/system/ai/health', '/api/settings', '/api/dashboard/summary', '/api/dashboard/jobs', '/api/dashboard/outreach', '/api/profile', '/api/profile/resumes', '/api/profile/resumes/1/file', '/api/jobs', '/api/jobs/1', '/api/jobs/1/campaign', '/api/contacts', '/api/contacts/1', '/api/companies', '/api/outreach', '/api/outreach/1', '/api/gmail/status', '/api/followups', '/api/applications', '/api/interviews', '/api/discovery/sources', '/api/campaign-contacts/1', '/api/does-not-exist'];
    for (const p of reads) {
      const r = await request(app).get(p);
      expect(r.status, p).toBe(401);
    }
    const writes = [['post', '/api/jobs'], ['post', '/api/jobs/extract'], ['post', '/api/profile/resumes'], ['patch', '/api/settings'], ['post', '/api/outreach/generate'], ['post', '/api/outreach/1/send'], ['post', '/api/gmail/oauth/start'], ['post', '/api/gmail/disconnect'], ['delete', '/api/contacts/1'], ['put', '/api/profile']];
    for (const [m, p] of writes) {
      const r = await request(app)[m](p).set('X-Requested-With', 'job-agent').set('Origin', LOCAL_ORIGIN).send({});
      expect(r.status, `${m} ${p}`).toBe(401);
    }
  });

  it('CSRF: login and writes need X-Requested-With and the exact app origin; writes also need the session CSRF token', async () => {
    const app = localAuthApp();
    // Login CSRF: a cross-site form post or fetch can't sign the browser in.
    expect((await request(app).post('/api/auth/login').set('Origin', LOCAL_ORIGIN).send({ password: TEST_PASSWORD })).body.error.code).toBe('CSRF_REJECTED');
    for (const origin of [null, 'https://evil.example', 'http://localhost:4000', 'null', `${LOCAL_ORIGIN}.evil.example`]) {
      const r = await login(app, undefined, { origin });
      expect(r.status, String(origin)).toBe(403);
      expect(r.body.error.code).toBe('CSRF_REJECTED');
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    const s = await signIn(app, { origin: LOCAL_ORIGIN, cookieName: 'jsa_session' });
    expect((await s.patch('/api/settings').send({})).status).not.toBe(403);
    // Right cookie and token, wrong origin.
    const cross = await request(app).patch('/api/settings').set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('X-CSRF-Token', s.csrfToken).set('Origin', 'https://evil.example').send({});
    expect(cross.status).toBe(403);
    // Right cookie and origin, no token / another session's token.
    const other = await signIn(app, { origin: LOCAL_ORIGIN, cookieName: 'jsa_session' });
    for (const token of [null, other.csrfToken]) {
      const r = request(app).patch('/api/settings').set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('Origin', LOCAL_ORIGIN);
      if (token) r.set('X-CSRF-Token', token);
      expect((await r.send({})).body.error.code).toBe('CSRF_REJECTED');
    }
    // GET needs no token.
    expect((await s.get('/api/settings')).status).toBe(200);
  });

  it('sign-in is rate-limited; only failures count', async () => {
    const app = localAuthApp({ loginLimit: { perClient: 2, global: 10 } });
    for (let i = 0; i < 5; i++) expect((await login(app)).status).toBe(200); // successes don't count
    expect((await login(app, { password: 'nope nope nope' })).status).toBe(401);
    expect((await login(app, { password: 'nope nope nope' })).status).toBe(401);
    const blocked = await login(app);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('LOGIN_RATE_LIMITED');
  });

  it('responses never contain the hash, the secrets or the session id; auth responses are not cached', async () => {
    const app = localAuthApp();
    const r = await login(app);
    const s = await request(app).get('/api/auth/session').set('Cookie', cookieFrom(r, 'jsa_session'));
    for (const res of [r, s]) {
      const text = JSON.stringify(res.body) + JSON.stringify(res.headers);
      expect(text).not.toContain(TEST_HASH);
      expect(text).not.toContain(TEST_SESSION_SECRET);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    expect(JSON.stringify(s.body)).not.toContain(cookieFrom(r, 'jsa_session').split('=')[1]);
  });

  it('sessions survive a backend restart when a session file is used', async () => {
    const file = path.join(tmpDir, 'restart.json');
    const a = localAuthApp({ sessionFile: file });
    const cookie = cookieFrom(await login(a), 'jsa_session');
    const b = localAuthApp({ sessionFile: file });
    expect((await request(b).get('/api/health').set('Cookie', cookie)).status).toBe(200);
  });

  it('refuses to build a public or production app without sign-in', () => {
    const proxySecret = crypto.randomBytes(32).toString('base64url');
    expect(() => createApp({ production: true, proxySecret, auth: null })).toThrow(/Sign-in/);
    expect(() => createApp({ allowedHosts: ['q.trycloudflare.com'], proxySecret, auth: null })).toThrow(/Sign-in/);
    expect(() => createApp({ production: true, proxySecret, auth: TEST_AUTH })).not.toThrow();
  });

  it('local development without a password is unchanged', async () => {
    const app = createApp();
    expect((await request(app).get('/api/profile')).status).toBe(200);
    expect((await request(app).post('/api/settings').send({})).body.error.code).toBe('CSRF_REJECTED'); // existing header check still applies
  });
});

/** Start the real server process; resolve with its exit code/output, or "listening". */
function startServer(extraEnv, { waitMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const env = { PATH: process.env.PATH, NODE_ENV: 'production', HOST: '127.0.0.1', DATABASE_FILE: ':memory:', TOKEN_ENCRYPTION_KEY: '0'.repeat(64), AI_PROVIDER: 'mock', BROWSER_RENDERING: 'off', LOG_LEVEL: 'info',
      ALLOWED_HOSTS: '', CF_ACCESS_TEAM_DOMAIN: '', CF_ACCESS_AUD: '', PROXY_SHARED_SECRET: '', EMAIL_SENDING: '', APP_PASSWORD_HASH: '', SESSION_SECRET: '', SESSION_TTL_HOURS: '', CLIENT_ORIGIN: 'https://p.pages.dev', ...extraEnv };
    const child = spawn(process.execPath, ['src/index.js'], { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const done = (r) => {
      clearTimeout(t);
      resolve({ ...r, child, get out() { return out; } });
    };
    child.stdout.on('data', (d) => {
      out += d;
      if (/API listening/.test(out)) done({ listening: true });
    });
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => done({ code }));
    const t = setTimeout(() => done({ timeout: true }), waitMs);
  });
}

describe('production startup with password sign-in', () => {
  const proxy = crypto.randomBytes(32).toString('base64url');
  const base = { ALLOWED_HOSTS: 'q-r-s.trycloudflare.com', PROXY_SHARED_SECRET: proxy };

  it('fails closed on missing, half-set, malformed or reused credentials, without printing them', async () => {
    const cases = [
      [{ ...base }, /requires sign-in/],
      [{ ...base, APP_PASSWORD_HASH: TEST_HASH }, /must be set together/],
      [{ ...base, SESSION_SECRET: TEST_SESSION_SECRET }, /must be set together/],
      [{ ...base, APP_PASSWORD_HASH: 'hunter2-plaintext', SESSION_SECRET: TEST_SESSION_SECRET }, /APP_PASSWORD_HASH is malformed/],
      [{ ...base, APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: 'weak' }, /SESSION_SECRET must be at least/],
      [{ ...base, APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: proxy }, /different from PROXY_SHARED_SECRET/],
      [{ ...base, APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: TEST_SESSION_SECRET, SESSION_TTL_HOURS: '9999' }, /SESSION_TTL_HOURS/],
    ];
    let port = 45110;
    for (const [env, msg] of cases) {
      const r = await startServer({ PORT: String(port++), ...env });
      expect(r.code, msg.source).toBe(1);
      expect(r.out).toMatch(msg);
      for (const v of [TEST_HASH, TEST_SESSION_SECRET, proxy, 'hunter2-plaintext']) expect(r.out).not.toContain(v);
    }
  }, 60000);

  it('starts with full settings; logs contain no password, hash, secrets, cookies or tokens', async () => {
    const r = await startServer({ PORT: '45120', ...base, APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: TEST_SESSION_SECRET });
    try {
      expect(r.listening).toBe(true);
      const url = 'http://127.0.0.1:45120';
      const hdr = { Host: 'q-r-s.trycloudflare.com', 'X-Proxy-Auth': proxy, 'X-Requested-With': 'job-agent', Origin: 'https://p.pages.dev', 'Content-Type': 'application/json' };
      const wrong = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'definitely-wrong-pw' }) });
      expect(wrong.status).toBe(401);
      const ok = await fetch(`${url}/api/auth/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: TEST_PASSWORD }) });
      expect(ok.status).toBe(200);
      const cookie = ok.headers.getSetCookie()[0].split(';')[0];
      const { csrfToken } = await ok.json();
      const me = await fetch(`${url}/api/settings`, { headers: { ...hdr, Cookie: cookie } });
      expect(me.status).toBe(200);
      await new Promise((res) => setTimeout(res, 200));
      for (const v of [TEST_PASSWORD, 'definitely-wrong-pw', TEST_HASH, TEST_SESSION_SECRET, proxy, cookie.split('=')[1], csrfToken]) expect(r.out).not.toContain(v);
      expect(r.out).toMatch(/Sign-in failed/);
      expect(r.out).toMatch(/Signed in/);
    } finally {
      r.child.kill('SIGTERM');
    }
  }, 20000);
});
