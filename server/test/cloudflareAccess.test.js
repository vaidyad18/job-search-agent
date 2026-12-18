import { describe, it, expect, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { TEST_AUTH, TEST_HASH, TEST_PASSWORD, TEST_SESSION_SECRET, PAGES_ORIGIN } from './authHelpers.js';
import { createAccessVerifier } from '../src/middleware/cloudflareAccess.js';
import { parseAccessConfig, parseAllowedHosts, accessRequired } from '../src/config/deployment.js';
import { TEAM, ISSUER, AUD, OTHER_AUD, makeKey, sign, fakeCerts, at } from './accessHelpers.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const K1 = makeKey('key-1');
const K2 = makeKey('key-2');
const nowSec = () => Math.floor(Date.now() / 1000);

describe('Access JWT verification', () => {
  let certs;
  let v;
  let clock;
  beforeEach(() => {
    certs = fakeCerts([K1]);
    clock = Date.now();
    v = createAccessVerifier({ teamDomain: TEAM, audiences: [AUD], fetchImpl: certs, now: () => clock });
  });
  const rejects = async (token, reason) => expect(v.verify(token)).rejects.toMatchObject({ reason });

  it('accepts a valid token and fetches keys only from the team certs URL, without following redirects', async () => {
    const claims = await v.verify(sign(K1));
    expect(claims).toMatchObject({ iss: ISSUER, common_name: 'pages-proxy.access' });
    expect(certs.state.calls).toEqual([{ url: `https://${TEAM}/cdn-cgi/access/certs`, redirect: 'error' }]);
    await v.verify(sign(K1)); // cached
    expect(certs.state.calls).toHaveLength(1);
  });

  it('accepts aud given as a string and any configured audience', async () => {
    await expect(v.verify(sign(K1, { aud: AUD }))).resolves.toBeTruthy();
    const two = createAccessVerifier({ teamDomain: TEAM, audiences: [OTHER_AUD, AUD], fetchImpl: certs });
    await expect(two.verify(sign(K1, { aud: [OTHER_AUD] }))).resolves.toBeTruthy();
  });

  it('rejects wrong issuer, wrong audience, missing audience', async () => {
    await rejects(sign(K1, { iss: 'https://other.cloudflareaccess.com' }), 'wrong issuer');
    await rejects(sign(K1, { iss: `${ISSUER}/` }), 'wrong issuer');
    await rejects(sign(K1, { aud: [OTHER_AUD] }), 'wrong audience');
    await rejects(sign(K1, { aud: [] }), 'wrong audience');
  });

  it('enforces exp (required), nbf and iat with 60 s leeway', async () => {
    await rejects(sign(K1, { exp: nowSec() - 61 }), 'expired');
    await expect(v.verify(sign(K1, { exp: nowSec() - 30 }))).resolves.toBeTruthy(); // within skew
    await rejects(sign(K1, { exp: undefined }), 'missing expiry');
    await rejects(sign(K1, { exp: String(nowSec() + 600) }), 'missing expiry');
    await rejects(sign(K1, { nbf: nowSec() + 120 }), 'not yet valid');
    await rejects(sign(K1, { nbf: 'soon' }), 'not yet valid');
    await expect(v.verify(sign(K1, { nbf: nowSec() + 30 }))).resolves.toBeTruthy();
    await rejects(sign(K1, { iat: nowSec() + 3600 }), 'issued in the future');
    clock = Date.now() + 11 * 60_000; // token minted now, checked 11 minutes later
    await rejects(sign(K1, { exp: nowSec() + 600 }), 'expired');
  });

  it('rejects forged and malformed tokens', async () => {
    const good = sign(K1);
    const [h, p, s] = good.split('.');
    // payload tampering
    const evil = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), aud: [AUD], common_name: 'attacker' })).toString('base64url');
    await rejects(`${h}.${evil}.${s}`, 'bad signature');
    // signed by another key that claims K1's kid
    const imposter = { ...makeKey('key-1') };
    await rejects(sign(imposter), 'bad signature');
    // alg "none" and HMAC with the public key as secret (algorithm confusion)
    const none = Buffer.from(JSON.stringify({ alg: 'none', kid: 'key-1' })).toString('base64url');
    await rejects(`${none}.${p}.`, 'not a compact JWS');
    await rejects(`${none}.${p}.AAAA`, 'unexpected algorithm');
    const hs = Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'key-1' })).toString('base64url');
    const mac = crypto.createHmac('sha256', JSON.stringify(K1.jwk)).update(`${hs}.${p}`).digest('base64url');
    await rejects(`${hs}.${p}.${mac}`, 'unexpected algorithm');
    // missing kid, garbage, wrong part count, oversized
    await rejects(sign(K1, {}, { kid: undefined }), 'missing key id');
    await rejects('not-a-jwt', 'not a compact JWS');
    await rejects('a.b', 'not a compact JWS');
    await rejects('a.b.c!', 'not a compact JWS');
    await rejects(`${'a'.repeat(9000)}.b.c`, 'missing or oversized token');
    await rejects(undefined, 'missing or oversized token');
    await rejects('e30.e30.e30', 'unexpected algorithm');
  });

  it('handles key rotation: an unknown kid triggers one refresh, rate-limited', async () => {
    await v.verify(sign(K1));
    certs.state.keys = [K1, K2]; // Cloudflare publishes a new key
    clock += 31_000;
    await expect(v.verify(sign(K2, at(clock)))).resolves.toBeTruthy();
    expect(certs.state.calls).toHaveLength(2);
    // forged unknown key ids can't make us hammer the certs endpoint
    const K3 = makeKey('key-3');
    await expect(v.verify(sign(K3, at(clock)))).rejects.toMatchObject({ reason: 'unknown key id' });
    await expect(v.verify(sign(K3, at(clock)))).rejects.toMatchObject({ reason: 'unknown key id' });
    expect(certs.state.calls).toHaveLength(2);
    // old key retired → tokens signed with it are refused after the next refresh
    certs.state.keys = [K2];
    clock += 11 * 60_000;
    await expect(v.verify(sign(K2, at(clock)))).resolves.toBeTruthy();
    clock += 31_000;
    await expect(v.verify(sign(K1, at(clock)))).rejects.toMatchObject({ reason: 'unknown key id' });
  });

  it('keeps the last good keys when a refresh fails, and fails closed with no keys at all', async () => {
    await v.verify(sign(K1));
    certs.state.fail = true;
    clock += 11 * 60_000; // cache expired, refresh fails
    await expect(v.verify(sign(K1, at(clock)))).resolves.toBeTruthy();
    const cold = createAccessVerifier({ teamDomain: TEAM, audiences: [AUD], fetchImpl: fakeCerts([]) });
    await expect(cold.verify(sign(K1))).rejects.toMatchObject({ reason: 'no signing keys available', unavailable: true });
  });

  it('ignores unusable keys in the JWKS', async () => {
    const odd = fakeCerts([]);
    odd.state.keys = [{ jwk: { kty: 'EC', kid: 'ec' } }, { jwk: { ...K1.jwk, alg: 'RS512' } }, { jwk: { ...K1.jwk, use: 'enc' } }, K2];
    const vv = createAccessVerifier({ teamDomain: TEAM, audiences: [AUD], fetchImpl: odd });
    await expect(vv.verify(sign(K1))).rejects.toMatchObject({ reason: 'unknown key id' });
    await expect(vv.verify(sign(K2))).resolves.toBeTruthy();
  });

  it('refuses to build a verifier for a non-Cloudflare key source or a bad audience', () => {
    for (const teamDomain of ['evil.example.com', 'https://testteam.cloudflareaccess.com', 'testteam.cloudflareaccess.com.evil.com', 'x.cloudflareaccess.com/path'])
      expect(() => createAccessVerifier({ teamDomain, audiences: [AUD] })).toThrow();
    expect(() => createAccessVerifier({ teamDomain: TEAM, audiences: [] })).toThrow();
    expect(() => createAccessVerifier({ teamDomain: TEAM, audiences: ['short'] })).toThrow();
  });
});

describe('deployment configuration', () => {
  it('parses ALLOWED_HOSTS strictly', () => {
    expect(parseAllowedHosts('')).toEqual([]);
    expect(parseAllowedHosts(' API.Example.com , api.example.com')).toEqual(['api.example.com']);
    for (const bad of ['https://api.example.com', 'api.example.com:443', '*.example.com', 'api.example.com/x', '1.2.3.4', 'localhost'])
      expect(() => parseAllowedHosts(bad)).toThrow();
  });

  it('parses Access settings and requires both together', () => {
    expect(parseAccessConfig({})).toBe(null);
    expect(parseAccessConfig({ teamDomain: 'TestTeam.cloudflareaccess.com', aud: `${AUD}` })).toEqual({ teamDomain: TEAM, audiences: [AUD] });
    expect(() => parseAccessConfig({ teamDomain: TEAM })).toThrow(/together/);
    expect(() => parseAccessConfig({ aud: AUD })).toThrow(/together/);
    expect(() => parseAccessConfig({ teamDomain: 'evil.example.com', aud: AUD })).toThrow(/team domain/);
    expect(() => parseAccessConfig({ teamDomain: TEAM, aud: 'nothex' })).toThrow(/AUD/);
  });

  it('requires Access in production and whenever a public host is allowed', () => {
    expect(accessRequired({ production: false, allowedHosts: [] })).toBe(false);
    expect(accessRequired({ production: true, allowedHosts: [] })).toBe(true);
    expect(accessRequired({ production: false, allowedHosts: ['api.example.com'] })).toBe(true);
  });
});

describe('app with Cloudflare Access', () => {
  const access = { teamDomain: TEAM, audiences: [AUD] };
  const mk = (opts = {}) => createApp({ allowedHosts: ['api.example.com'], access, proxySecret: null, auth: TEST_AUTH, clientOrigin: PAGES_ORIGIN, accessVerifier: createAccessVerifier({ ...access, fetchImpl: fakeCerts([K1]) }), ...opts });

  it('refuses to build an app in production or with public hosts without sign-in and a proxy credential', () => {
    expect(() => createApp({ production: true, access: null, proxySecret: null, auth: TEST_AUTH, allowedHosts: [] })).toThrow(/proxy credential/);
    expect(() => createApp({ production: false, access: null, proxySecret: null, auth: TEST_AUTH, allowedHosts: ['api.example.com'] })).toThrow(/proxy credential/);
    expect(() => createApp({ production: true, access, proxySecret: null, auth: null, allowedHosts: [] })).toThrow(/Sign-in/);
  });

  it('requires a valid token on every route, including from localhost (no bypass)', async () => {
    const app = mk({ production: true });
    for (const host of ['api.example.com', 'localhost:4000', '127.0.0.1']) {
      const r = await request(app).get('/api/health').set('Host', host);
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('ACCESS_REQUIRED');
    }
    const bad = await request(app).get('/api/profile').set('Host', 'api.example.com').set('Cf-Access-Jwt-Assertion', sign(K1, { aud: [OTHER_AUD] }));
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('ACCESS_DENIED');
    expect(JSON.stringify(bad.body)).not.toMatch(/audience|issuer|signature/); // no detail for the caller
    const notFound = await request(app).get('/api/definitely-missing').set('Host', 'api.example.com');
    expect(notFound.status).toBe(401); // unauthenticated callers can't even probe routes
  });

  it('serves the API with a valid token on the allowed host, and still blocks other hosts and CSRF', async () => {
    const app = mk();
    // Past Access, the user's own sign-in still applies.
    const ok = await request(app).get('/api/auth/session').set('Host', 'api.example.com').set('Cf-Access-Jwt-Assertion', sign(K1));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ required: true, authenticated: false });
    const noSession = await request(app).get('/api/health').set('Host', 'api.example.com').set('Cf-Access-Jwt-Assertion', sign(K1));
    expect(noSession.status).toBe(401);
    expect(noSession.body.error.code).toBe('AUTH_REQUIRED');
    const otherHost = await request(app).get('/api/health').set('Host', 'evil.example.com').set('Cf-Access-Jwt-Assertion', sign(K1));
    expect(otherHost.status).toBe(403);
    expect(otherHost.body.error.code).toBe('HOST_NOT_ALLOWED');
    const csrf = await request(app).post('/api/settings').set('Host', 'api.example.com').set('Cf-Access-Jwt-Assertion', sign(K1)).send({});
    expect(csrf.body.error.code).toBe('CSRF_REJECTED');
  });

  it('does not accept the Access cookie in place of the header', async () => {
    const r = await request(mk()).get('/api/health').set('Host', 'api.example.com').set('Cookie', `CF_Authorization=${sign(K1)}`);
    expect(r.status).toBe(401);
  });

  it('answers 503 (not open) when signing keys cannot be loaded', async () => {
    const certs = fakeCerts([K1]);
    certs.state.fail = true;
    const app = mk({ accessVerifier: createAccessVerifier({ ...access, fetchImpl: certs }) });
    const r = await request(app).get('/api/health').set('Host', 'api.example.com').set('Cf-Access-Jwt-Assertion', sign(K1));
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('ACCESS_UNAVAILABLE');
  });
});

describe('local development (no Access configured)', () => {
  const app = createApp();
  it('works on localhost without any token', async () => {
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
  it('refuses traffic that came through Cloudflare, even with Host rewritten to localhost', async () => {
    for (const h of ['cf-ray', 'cf-connecting-ip', 'cf-access-jwt-assertion']) {
      const r = await request(app).get('/api/health').set(h, 'x');
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('ACCESS_NOT_CONFIGURED');
    }
  });
  it('still refuses non-local hosts', async () => {
    expect((await request(app).get('/api/health').set('Host', 'api.example.com')).status).toBe(403);
  });
});

/** Start the real server process with the given environment; resolve with its exit code/output, or "listening". */
function startServer(extraEnv, { waitMs = 8000 } = {}) {
  return new Promise((resolve) => {
    const env = { PATH: process.env.PATH, NODE_ENV: 'production', HOST: '127.0.0.1', DATABASE_FILE: ':memory:', TOKEN_ENCRYPTION_KEY: '0'.repeat(64), AI_PROVIDER: 'mock', BROWSER_RENDERING: 'off', LOG_LEVEL: 'info',
      // Explicit blanks override any .env on the machine (existing env vars win; blank = unset).
      ALLOWED_HOSTS: '', CF_ACCESS_TEAM_DOMAIN: '', CF_ACCESS_AUD: '', PROXY_SHARED_SECRET: '', EMAIL_SENDING: '', APP_PASSWORD_HASH: '', SESSION_SECRET: '', SESSION_TTL_HOURS: '', CLIENT_ORIGIN: PAGES_ORIGIN, ...extraEnv };
    const child = spawn(process.execPath, ['src/index.js'], { cwd: SERVER_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const done = (r) => {
      clearTimeout(t);
      resolve({ ...r, out, child });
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

describe('production startup fails closed', () => {
  it('exits without sign-in settings, and without a proxy credential', async () => {
    const r = await startServer({ PORT: '45101' });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/NODE_ENV=production requires sign-in/);
    const noProxy = await startServer({ PORT: '45101', APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: TEST_SESSION_SECRET });
    expect(noProxy.code).toBe(1);
    expect(noProxy.out).toMatch(/NODE_ENV=production requires a proxy credential/);
  });

  it('exits when a public host is allowed without authentication, even in development', async () => {
    const r = await startServer({ NODE_ENV: 'development', PORT: '45102', ALLOWED_HOSTS: 'api.example.com' });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/ALLOWED_HOSTS \(the API is reachable beyond localhost\) requires sign-in/);
  });

  it('exits with only half of the Access settings, or a non-Cloudflare team domain', async () => {
    expect((await startServer({ PORT: '45103', CF_ACCESS_TEAM_DOMAIN: TEAM })).code).toBe(1);
    expect((await startServer({ PORT: '45104', CF_ACCESS_TEAM_DOMAIN: 'evil.example.com', CF_ACCESS_AUD: AUD })).code).toBe(1);
  });

  it('Quick Tunnel mode: exits with a weak secret; starts with a strong one, refuses requests without it, sending off by default', async () => {
    const weak = await startServer({ PORT: '45106', ALLOWED_HOSTS: 'quiet-river-1234.trycloudflare.com', PROXY_SHARED_SECRET: 'password123' });
    expect(weak.code).toBe(1);
    expect(weak.out).toMatch(/PROXY_SHARED_SECRET must be at least 32 random bytes/);
    expect(weak.out).not.toContain('password123');
    const secret = crypto.randomBytes(32).toString('base64url');
    const r = await startServer({ PORT: '45107', ALLOWED_HOSTS: 'quiet-river-1234.trycloudflare.com', PROXY_SHARED_SECRET: secret, APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: TEST_SESSION_SECRET });
    try {
      expect(r.listening).toBe(true);
      expect(r.out).not.toContain(secret);
      expect(r.out).not.toContain(TEST_HASH);
      expect(r.out).not.toContain(TEST_SESSION_SECRET);
      const none = await fetch('http://127.0.0.1:45107/api/health');
      expect(none.status).toBe(401);
      expect((await none.json()).error.code).toBe('PROXY_AUTH_REQUIRED');
      const noSession = await fetch('http://127.0.0.1:45107/api/gmail/status', { headers: { 'X-Proxy-Auth': secret } });
      expect(noSession.status).toBe(401);
      expect((await noSession.json()).error.code).toBe('AUTH_REQUIRED');
      const login = await fetch('http://127.0.0.1:45107/api/auth/login', {
        method: 'POST',
        headers: { 'X-Proxy-Auth': secret, 'X-Requested-With': 'job-agent', Origin: PAGES_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: TEST_PASSWORD }),
      });
      expect(login.status).toBe(200);
      const cookie = login.headers.getSetCookie()[0];
      expect(cookie).toMatch(/^__Host-jsa_session=[^;]+; Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=604800/);
      const ok = await fetch('http://127.0.0.1:45107/api/gmail/status', { headers: { 'X-Proxy-Auth': secret, Cookie: cookie.split(';')[0] } });
      expect(ok.status).toBe(200);
      expect((await ok.json()).sending_enabled).toBe(false); // production default until EMAIL_SENDING=enabled
    } finally {
      r.child.kill('SIGTERM');
    }
  }, 20000);

  it('starts with full settings and still refuses unauthenticated requests', async () => {
    const r = await startServer({ PORT: '45105', ALLOWED_HOSTS: 'api.example.com', CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD, APP_PASSWORD_HASH: TEST_HASH, SESSION_SECRET: TEST_SESSION_SECRET });
    try {
      expect(r.listening).toBe(true);
      const res = await fetch('http://127.0.0.1:45105/api/health');
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe('ACCESS_REQUIRED');
    } finally {
      r.child.kill('SIGTERM');
    }
  }, 15000);
});
