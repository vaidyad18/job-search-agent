import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { proxyAuthGuard } from '../src/middleware/proxyAuth.js';
import { AccessTokenError } from '../src/middleware/cloudflareAccess.js';
import { parseProxySecret } from '../src/config/deployment.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { __setEmailSendingForTest } from '../src/services/gmail/sendingSwitch.js';
import { getAiProvider } from '../src/ai/index.js';
import { getDb } from '../src/db/connection.js';
import { env } from '../src/config/env.js';
import { proxyRequest, readConfig, SESSION_COOKIE } from '../../functions/api/[[path]].js';
import { TEAM } from './accessHelpers.js';
import { TEST_AUTH, TEST_PASSWORD, signIn } from './authHelpers.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

/**
 * The free setup: Pages (public login screen) → Pages Function (adds the shared secret, forwards only the session cookie)
 * → https://<random>.trycloudflare.com → cloudflared → Express (checks the shared secret, then the user's session).
 * No Cloudflare Access anywhere.
 */

const SECRET = crypto.randomBytes(32).toString('base64url');
const TUNNEL_HOST = 'quiet-river-1234.trycloudflare.com';
const PAGES = 'https://project.pages.dev';
const PAGES_ENV = { API_ORIGIN: `https://${TUNNEL_HOST}`, PROXY_SHARED_SECRET: SECRET };
const quickApp = (opts = {}) => createApp({ production: true, allowedHosts: [TUNNEL_HOST], access: null, proxySecret: SECRET, auth: TEST_AUTH, clientOrigin: PAGES, ...opts });

/**
 * Simulated Quick Tunnel: https://<random>.trycloudflare.com is public and unauthenticated — it forwards whatever it
 * receives to 127.0.0.1:<port> (only that port), adding Cloudflare's headers. No Access in front.
 */
function makeTunnel(getPort, log = []) {
  return async (url, init) => {
    const u = new URL(url);
    if (u.host !== TUNNEL_HOST) throw new Error('only the tunnel URL is reachable');
    const h = Object.fromEntries(new Headers(init?.headers || {}));
    log.push({ path: u.pathname, proxyAuth: h['x-proxy-auth'] === SECRET, cookie: h.cookie });
    const headers = { ...h, host: TUNNEL_HOST, 'cf-ray': 'test-ray', 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1, 203.0.113.9' };
    const body = init?.body ? Buffer.from(init.body) : undefined;
    if (body) headers['content-length'] = String(body.length);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: getPort(), path: u.pathname + u.search, method: init?.method || 'GET', headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) for (const x of [].concat(v)) out.append(k, x);
          resolve(new Response([204, 304].includes(res.statusCode) ? null : Buffer.concat(chunks), { status: res.statusCode, headers: out }));
        });
      });
      req.on('error', reject);
      req.end(body);
    });
  };
}

/** A minimal browser for the Pages site: a cookie jar for this host, Origin on writes, the CSRF token after sign-in. */
function makeBrowser(tunnel, { pagesEnv = PAGES_ENV, ip = '198.51.100.20' } = {}) {
  const b = { jar: new Map(), csrf: null, ip };
  b.fetch = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    if (b.jar.size) headers.set('cookie', [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const method = init.method || 'GET';
    if (method !== 'GET') {
      headers.set('Origin', PAGES);
      headers.set('X-Requested-With', 'job-agent');
      if (b.csrf) headers.set('X-CSRF-Token', b.csrf);
    }
    headers.set('CF-Connecting-IP', b.ip); // set by Cloudflare's edge in front of Pages
    const r = await proxyRequest(new Request(`${PAGES}${path}`, { ...init, method, headers }), pagesEnv, { fetch: tunnel });
    for (const c of r.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';').map((s) => s.trim());
      const i = pair.indexOf('=');
      const [name, value] = [pair.slice(0, i), pair.slice(i + 1)];
      if (attrs.some((a) => /^max-age=0$/i.test(a)) || !value) b.jar.delete(name);
      else b.jar.set(name, value);
    }
    return r;
  };
  b.post = (path, body) => b.fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  b.login = async (password = TEST_PASSWORD) => {
    const r = await b.post('/api/auth/login', { password });
    if (r.ok) b.csrf = (await r.clone().json()).csrfToken;
    return r;
  };
  return b;
}

function fakeGoogle(google) {
  const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@gmail.com', email_verified: true })).toString('base64url')}.y`;
  __setGoogleFetch(async (url, opts) => {
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      google.tokenCalls++;
      if (p.get('grant_type') === 'authorization_code') {
        if (p.get('code') !== 'good-code' || !p.get('code_verifier')) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        return Response.json({ access_token: 'at', refresh_token: 'rt-secret', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send', id_token: idToken });
      }
      return Response.json({ access_token: 'at2', expires_in: 3600 });
    }
    if (url.startsWith('https://gmail.googleapis.com')) {
      google.sent++;
      return Response.json({ id: 'm1', threadId: 't1' });
    }
    throw new Error(`unexpected ${url}`);
  });
  gmailService.__resetCache();
}

describe('proxy secret configuration', () => {
  it('requires at least 32 random bytes', () => {
    expect(parseProxySecret('')).toBe(null);
    expect(parseProxySecret(SECRET)).toBe(SECRET);
    expect(parseProxySecret(crypto.randomBytes(32).toString('hex'))).toHaveLength(64);
    for (const weak of ['short', 'a'.repeat(64), 'abababababababababababababababababababababab', `${SECRET.slice(0, 40)}`, `${SECRET}!`, `${SECRET} x`])
      expect(() => parseProxySecret(weak)).toThrow(/PROXY_SHARED_SECRET/);
  });

  it('the guard refuses to start with a weak secret', () => {
    expect(() => proxyAuthGuard('weak')).toThrow();
    expect(() => proxyAuthGuard(undefined)).toThrow();
  });
});

describe('backend: proxy credential on every request, then the user session', () => {
  const app = quickApp();
  const host = (r) => r.set('Host', TUNNEL_HOST);

  it('missing credential → 401 on every route, including sign-in, unknown routes and static paths', async () => {
    for (const p of ['/api/health', '/api/auth/session', '/api/profile', '/api/gmail/status', '/api/nope', '/']) {
      const r = await host(request(app).get(p));
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('PROXY_AUTH_REQUIRED');
    }
    const login = await host(request(app).post('/api/auth/login')).set('X-Requested-With', 'job-agent').set('Origin', PAGES).send({ password: TEST_PASSWORD });
    expect(login.status).toBe(401);
    expect(login.body.error.code).toBe('PROXY_AUTH_REQUIRED');
    expect(login.headers['set-cookie']).toBeUndefined();
  });

  it('invalid credential → 401 with a generic message (wrong value, prefix, longer, case, rotated, huge)', async () => {
    for (const bad of [crypto.randomBytes(32).toString('base64url'), SECRET.slice(0, -1), `${SECRET}x`, SECRET.toUpperCase(), `${SECRET.slice(1)}${SECRET[0]}`, 'x'.repeat(5000)]) {
      const r = await host(request(app).get('/api/profile')).set('X-Proxy-Auth', bad);
      expect(r.status).toBe(401);
      expect(r.body.error).toEqual({ code: 'PROXY_AUTH_DENIED', message: 'Authentication failed' });
      expect(JSON.stringify(r.body)).not.toContain(SECRET);
    }
  });

  it('a credential in another header, the query string or a cookie is not accepted', async () => {
    for (const [k, v] of [['Authorization', `Bearer ${SECRET}`], ['X-Proxy-Secret', SECRET], ['Cookie', `x-proxy-auth=${SECRET}`]]) {
      expect((await host(request(app).get('/api/auth/session')).set(k, v)).status).toBe(401);
    }
    expect((await host(request(app).get(`/api/auth/session?x-proxy-auth=${SECRET}`))).status).toBe(401);
  });

  it('a valid credential alone is not enough: the user must still sign in', async () => {
    const session = await host(request(app).get('/api/auth/session')).set('X-Proxy-Auth', SECRET);
    expect(session.status).toBe(200);
    expect(session.body).toEqual({ required: true, authenticated: false });
    for (const p of ['/api/health', '/api/profile', '/api/gmail/status', '/api/nope']) {
      const r = await host(request(app).get(p)).set('X-Proxy-Auth', SECRET);
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('AUTH_REQUIRED');
    }
    const s = await signIn(app, { headers: { Host: TUNNEL_HOST, 'X-Proxy-Auth': SECRET }, origin: PAGES });
    expect(s.res.status).toBe(200);
    expect((await s.get('/api/health')).status).toBe(200);
  });

  it('host, CSRF and forwarded-header rules still apply', async () => {
    const otherHost = await request(app).get('/api/auth/session').set('Host', 'other-words-99.trycloudflare.com').set('X-Proxy-Auth', SECRET);
    expect(otherHost.body.error.code).toBe('HOST_NOT_ALLOWED'); // exact tunnel host only, no wildcard
    const csrf = await host(request(app).post('/api/auth/login')).set('X-Proxy-Auth', SECRET).set('Origin', PAGES).send({ password: TEST_PASSWORD });
    expect(csrf.body.error.code).toBe('CSRF_REJECTED');
    expect(app.get('trust proxy')).toBe(false); // X-Forwarded-For is never trusted
  });

  it('production has no localhost bypass', async () => {
    const r = await request(app).get('/api/auth/session').set('Host', 'localhost:4000');
    expect(r.status).toBe(401);
  });

  it('with both proxy secret and Access configured, both are required', async () => {
    const both = quickApp({ access: { teamDomain: TEAM, audiences: ['c'.repeat(64)] }, accessVerifier: { verify: async (t) => { if (t !== 'valid-jwt') throw new AccessTokenError('test'); return {}; } } });
    const probe = () => host(request(both).get('/api/auth/session'));
    expect((await probe()).status).toBe(401);
    expect((await probe().set('X-Proxy-Auth', SECRET)).status).toBe(401); // no Access JWT
    expect((await probe().set('Cf-Access-Jwt-Assertion', 'valid-jwt')).status).toBe(401); // no secret
    expect((await probe().set('X-Proxy-Auth', SECRET).set('Cf-Access-Jwt-Assertion', 'valid-jwt')).status).toBe(200);
  });

  it('local development is unchanged: no credential or sign-in needed, Cloudflare traffic refused', async () => {
    const local = createApp();
    expect((await request(local).get('/api/health')).status).toBe(200);
    expect((await request(local).get('/api/auth/session')).body).toEqual({ required: false, authenticated: false });
    expect((await request(local).post('/api/auth/login').set('X-Requested-With', 'job-agent').send({ password: 'x' })).body.error.code).toBe('AUTH_NOT_CONFIGURED');
    expect((await request(local).get('/api/health').set('cf-ray', 'x').set('X-Proxy-Auth', SECRET)).status).toBe(403);
  });
});

describe('Pages Function: configuration without Cloudflare Access', () => {
  it('needs only API_ORIGIN and the shared secret; refuses weak or half-set credentials', () => {
    expect(readConfig(PAGES_ENV)).toEqual({ apiOrigin: `https://${TUNNEL_HOST}`, proxySecret: SECRET, clientId: null, clientSecret: null, access: null });
    expect(readConfig({ ...PAGES_ENV, PROXY_SHARED_SECRET: '', CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 's' })).toMatchObject({ proxySecret: null, clientId: 'id' });
    for (const e of [{ ...PAGES_ENV, PROXY_SHARED_SECRET: '' }, { ...PAGES_ENV, PROXY_SHARED_SECRET: 'short' }, { ...PAGES_ENV, PROXY_SHARED_SECRET: 'a'.repeat(64) }, { ...PAGES_ENV, CF_ACCESS_CLIENT_ID: 'id' }, { ...PAGES_ENV, API_ORIGIN: '' }])
      expect(readConfig(e)).toBe(null);
  });
});

describe('Pages Function: cookies, headers and origin (unit)', () => {
  const SESSION = `${crypto.randomBytes(32).toString('base64url')}.${crypto.randomBytes(32).toString('base64url')}`;
  const recorder = (reply = () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })) => {
    const calls = [];
    const fn = async (url, init) => {
      calls.push({ url, method: init.method, headers: Object.fromEntries(init.headers) });
      return reply(url, init);
    };
    fn.calls = calls;
    return fn;
  };
  const run = (path, init, f) => proxyRequest(new Request(`${PAGES}${path}`, init), PAGES_ENV, { fetch: f });

  it('forwards only the session cookie; other cookies, Authorization and client proxy credentials are dropped', async () => {
    const f = recorder();
    await run(
      '/api/profile',
      {
        headers: {
          Cookie: `theme=dark; CF_Authorization=abc; ${SESSION_COOKIE}=${SESSION}; jsa_session=x; tracker=1`,
          Authorization: 'Bearer x',
          'X-Proxy-Auth': 'attacker-value',
          'X-Proxy-Client-IP': '10.0.0.1',
          'CF-Access-Client-Id': 'a',
          'X-Forwarded-For': '127.0.0.1',
          'X-Forwarded-Host': 'localhost',
          'CF-Connecting-IP': '203.0.113.7',
        },
      },
      f
    );
    const h = f.calls[0].headers;
    expect(h.cookie).toBe(`${SESSION_COOKIE}=${SESSION}`);
    expect(h['x-proxy-auth']).toBe(SECRET);
    expect(h['x-proxy-client-ip']).toBe('203.0.113.7'); // from Cloudflare's CF-Connecting-IP, never the client's own header
    for (const gone of ['authorization', 'cf-access-client-id', 'x-forwarded-for', 'x-forwarded-host', 'cf-connecting-ip', 'host']) expect(h[gone]).toBeUndefined();
  });

  it('a malformed session cookie is not forwarded at all', async () => {
    const f = recorder();
    await run('/api/profile', { headers: { Cookie: `${SESSION_COOKIE}=../../etc; other=1` } }, f);
    await run('/api/profile', { headers: { Cookie: `${SESSION_COOKIE}=${SESSION}x` } }, f);
    expect(f.calls.map((c) => c.headers.cookie)).toEqual([undefined, undefined]);
  });

  it('state-changing requests from another origin (or with no Origin) never reach the tunnel', async () => {
    const f = recorder();
    for (const origin of ['https://evil.example', 'https://other.project.pages.dev', 'null', null]) {
      const headers = { 'content-type': 'application/json', 'X-Requested-With': 'job-agent' };
      if (origin) headers.Origin = origin;
      const r = await run('/api/auth/login', { method: 'POST', headers, body: '{"password":"x"}' }, f);
      expect(r.status).toBe(403);
      expect((await r.json()).error.code).toBe('CSRF_REJECTED');
    }
    expect(f.calls).toHaveLength(0);
    const ok = await run('/api/auth/login', { method: 'POST', headers: { Origin: PAGES, 'content-type': 'application/json' }, body: '{}' }, f);
    expect(ok.status).toBe(200);
    expect(f.calls[0].headers.origin).toBe(PAGES);
  });

  it('passes through only the session Set-Cookie, and never one with a Domain attribute', async () => {
    const good = `${SESSION_COOKIE}=${SESSION}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=604800`;
    const f = recorder(() => {
      const h = new Headers({ 'content-type': 'application/json' });
      h.append('set-cookie', good);
      h.append('set-cookie', 'tracker=1; Path=/');
      h.append('set-cookie', `${SESSION_COOKIE}=evil; Domain=pages.dev; Path=/; Secure`);
      h.append('set-cookie', 'CF_Authorization=x; Domain=trycloudflare.com');
      return new Response('{}', { status: 200, headers: h });
    });
    const r = await run('/api/auth/session', {}, f);
    expect(r.headers.getSetCookie()).toEqual([good]);
  });

  it('keeps path, target and size protections', async () => {
    const f = recorder();
    expect((await run('/apiary', {}, f)).status).toBe(404);
    expect((await run('/api/../api/%2e%2e/health', {}, f)).status).toBe(404);
    const big = await run('/api/profile/import', { method: 'POST', headers: { Origin: PAGES }, body: new Uint8Array(6 * 1024 * 1024 + 1) }, f);
    expect(big.status).toBe(413);
    expect(f.calls).toHaveLength(0);
    await run('/api/jobs?API_ORIGIN=https://evil.example', { headers: { 'X-Api-Origin': 'https://evil.example', 'X-Forwarded-Host': 'evil.example' } }, f);
    expect(f.calls[0].url).toBe(`https://${TUNNEL_HOST}/api/jobs?API_ORIGIN=https://evil.example`);
  });
});

describe('Browser → Pages Function → Quick Tunnel → Express, end to end', () => {
  let server;
  let port;
  const calls = [];
  const tunnel = makeTunnel(() => port, calls);

  beforeAll(async () => {
    server = http.createServer(quickApp({ loginLimit: { perClient: 3, global: 6 } }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    calls.length = 0;
  });

  it('signed out: the session check works, every data endpoint is refused by the backend', async () => {
    const b = makeBrowser(tunnel);
    const s = await b.fetch('/api/auth/session');
    expect(s.status).toBe(200);
    expect(await s.json()).toEqual({ required: true, authenticated: false });
    for (const p of ['/api/health', '/api/profile', '/api/profile/resumes', '/api/contacts', '/api/jobs', '/api/outreach', '/api/gmail/status', '/api/dashboard/summary', '/api/settings', '/api/integrations/status', '/api/system/ai/health']) {
      const r = await b.fetch(p);
      expect(r.status, p).toBe(401);
      expect((await r.json()).error.code).toBe('AUTH_REQUIRED');
    }
    expect(calls.every((c) => c.proxyAuth)).toBe(true);
  });

  it('sign in → HttpOnly session cookie; refresh keeps it; logout ends it', async () => {
    const b = makeBrowser(tunnel, { ip: '198.51.100.21' });
    const bad = await b.login('wrong password here');
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: { code: 'LOGIN_FAILED', message: 'Incorrect password' } });
    expect(b.jar.size).toBe(0);

    const ok = await b.login();
    expect(ok.status).toBe(200);
    const [cookie] = ok.headers.getSetCookie();
    expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}\\.[A-Za-z0-9_-]{43}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=604800; Expires=`));
    expect(cookie).not.toMatch(/domain=/i);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    const body = await ok.json();
    expect(Object.keys(body).sort()).toEqual(['authenticated', 'csrfToken', 'expiresAt', 'required']);
    expect(JSON.stringify(body)).not.toContain(b.jar.get(SESSION_COOKIE)); // the session id never appears in a body

    // A page refresh asks for the session again with the same cookie.
    const again = await (await b.fetch('/api/auth/session')).json();
    expect(again).toMatchObject({ required: true, authenticated: true, csrfToken: body.csrfToken });
    expect((await b.fetch('/api/profile')).status).toBe(200);
    expect(calls.at(-1).cookie).toBe(`${SESSION_COOKIE}=${b.jar.get(SESSION_COOKIE)}`);

    const old = b.jar.get(SESSION_COOKIE);
    const out = await b.post('/api/auth/logout');
    expect(out.status).toBe(204);
    expect(out.headers.getSetCookie()[0]).toMatch(new RegExp(`^${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0`));
    expect(b.jar.size).toBe(0);
    b.jar.set(SESSION_COOKIE, old); // a copy kept by someone is dead too
    expect((await b.fetch('/api/profile')).status).toBe(401);
  });

  it('writes need the CSRF token as well as the cookie', async () => {
    const b = makeBrowser(tunnel, { ip: '198.51.100.22' });
    await b.login();
    const token = b.csrf;
    const patch = () => b.fetch('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' });
    b.csrf = null;
    const r = await patch();
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe('CSRF_REJECTED');
    b.csrf = 'x'.repeat(token.length);
    expect((await patch()).status).toBe(403);
    b.csrf = token;
    expect((await patch()).status).not.toBe(403);
  });

  it("sign-in attempts are rate-limited per visitor (Cloudflare's client IP), with a global backstop", async () => {
    const a = makeBrowser(tunnel, { ip: '198.51.100.31' });
    for (let i = 0; i < 3; i++) expect((await a.login('nope nope nope')).status).toBe(401);
    const limited = await a.login(); // even the right password has to wait
    expect(limited.status).toBe(429);
    expect((await limited.json()).error.code).toBe('LOGIN_RATE_LIMITED');
    const c = makeBrowser(tunnel, { ip: '198.51.100.32' }); // another visitor is unaffected…
    expect((await c.login()).status).toBe(200);
    for (let i = 0; i < 3; i++) await c.login('nope nope nope'); // …until the global limit (6 failures here)
    const d = makeBrowser(tunnel, { ip: '198.51.100.33' });
    expect((await d.login()).status).toBe(429);
  });

  it('direct requests to the Quick Tunnel URL are refused without the credential, even with a stolen session cookie', async () => {
    const s = await signIn(quickApp(), { headers: { Host: TUNNEL_HOST, 'X-Proxy-Auth': SECRET }, origin: PAGES });
    expect(s.cookie).toMatch(/^__Host-jsa_session=/);
    for (const p of ['/api/health', '/api/auth/session', '/api/profile', '/api/gmail/status', '/api/profile/resumes/1/file']) {
      const r = await tunnel(`https://${TUNNEL_HOST}${p}`, { headers: { Cookie: s.cookie } });
      expect(r.status).toBe(401);
      expect((await r.json()).error.code).toBe('PROXY_AUTH_REQUIRED');
    }
    const forged = await tunnel(`https://${TUNNEL_HOST}/api/profile`, { headers: { 'X-Forwarded-For': '127.0.0.1', 'X-Forwarded-Host': 'localhost', 'X-Proxy-Client-IP': '127.0.0.1' } });
    expect(forged.status).toBe(401);
  });

  it('a secret mismatch between Pages and the laptop is reported clearly (502), not passed through', async () => {
    const b = makeBrowser(tunnel, { pagesEnv: { ...PAGES_ENV, PROXY_SHARED_SECRET: crypto.randomBytes(32).toString('base64url') } });
    const r = await b.fetch('/api/auth/session');
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe('PROXY_AUTH_REJECTED');
  });

  it('the secret never reaches the browser', async () => {
    const b = makeBrowser(tunnel, { ip: '198.51.100.23' });
    const r = await b.login();
    const text = JSON.stringify([...r.headers]) + (await r.text());
    expect(text).not.toContain(SECRET);
    const echo = await proxyRequest(new Request(`${PAGES}/api/x`), PAGES_ENV, {
      fetch: async (_u, init) => new Response('{}', { status: 200, headers: { 'content-type': 'application/json', 'x-proxy-auth': init.headers.get('x-proxy-auth') } }),
    });
    expect(echo.headers.get('x-proxy-auth')).toBe(null);
  });
});

describe('Gmail OAuth and sending through the whole chain', () => {
  let server;
  let port;
  const google = { sent: 0, tokenCalls: 0 };
  const tunnel = makeTunnel(() => port);
  let b;

  beforeAll(async () => {
    server = http.createServer(quickApp());
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(async () => {
    google.sent = 0;
    google.tokenCalls = 0;
    fakeGoogle(google);
    b = makeBrowser(tunnel);
    expect((await b.login()).status).toBe(200);
  });
  afterEach(() => __setEmailSendingForTest(null));

  it('the session survives the Google redirect; state is still checked; scopes and redirect URI unchanged', async () => {
    const start = await b.post('/api/gmail/oauth/start');
    expect(start.status).toBe(200);
    const authUrl = new URL((await start.json()).url);
    expect(authUrl.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send'); // unchanged
    expect(authUrl.searchParams.get('redirect_uri')).toBe(env.GOOGLE_REDIRECT_URI); // from configuration, never the tunnel URL
    expect(authUrl.searchParams.get('redirect_uri')).not.toContain('trycloudflare');

    // Google sends the browser back: a top-level GET navigation from accounts.google.com, where SameSite=Lax cookies are sent.
    const before = b.jar.get(SESSION_COOKIE);
    const cb = await b.fetch(`/api/gmail/oauth/callback?code=good-code&state=${encodeURIComponent(authUrl.searchParams.get('state'))}`, { headers: { Referer: 'https://accounts.google.com/' } });
    expect(cb.status).toBe(302);
    const loc = new URL(cb.headers.get('location'));
    expect(`${loc.origin}${loc.pathname}`).toBe(`${new URL(env.CLIENT_ORIGIN).origin}/settings`);
    expect(loc.searchParams.get('gmail')).toBe('connected');
    expect(loc.host).not.toContain('trycloudflare');
    expect(b.jar.get(SESSION_COOKIE)).toBe(before); // still signed in, same session
    expect((await (await b.fetch('/api/gmail/status')).json()).connected).toBe(true);
    expect(google.sent).toBe(0);
  });

  it('a forged state is still rejected for a signed-in user', async () => {
    const cb = await b.fetch('/api/gmail/oauth/callback?code=good-code&state=forged-state');
    expect(new URL(cb.headers.get('location')).searchParams.get('gmail')).toBe('error');
    expect((await (await b.fetch('/api/gmail/status')).json()).connected).toBe(false);
  });

  it('a callback without a session connects nothing and sends the browser back to the app', async () => {
    const start = await b.post('/api/gmail/oauth/start');
    const state = new URL((await start.json()).url).searchParams.get('state');
    await b.post('/api/auth/logout');
    expect(b.jar.size).toBe(0);
    const cb = await b.fetch(`/api/gmail/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`);
    expect(cb.status).toBe(302);
    const loc = new URL(cb.headers.get('location'));
    expect(loc.pathname).toBe('/settings');
    expect(loc.searchParams.get('gmail')).toBe('error');
    expect(loc.searchParams.get('reason')).toMatch(/signed out/i);
    expect(google.tokenCalls).toBe(0); // the code was never exchanged
    expect(await getDb()('oauth_tokens').count({ n: '*' }).first()).toEqual({ n: 0 });
    expect(await getDb()('oauth_states').where({ state }).count({ n: '*' }).first()).toEqual({ n: 1 }); // not consumed by an anonymous caller
  });

  it('with sending off (the production default), a fully approved send is refused before anything is recorded', async () => {
    __setEmailSendingForTest(false);
    const start = await b.post('/api/gmail/oauth/start');
    const state = new URL((await start.json()).url).searchParams.get('state');
    await b.fetch(`/api/gmail/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`);
    const { job, contact } = await seedOutreach();
    getAiProvider().enqueue(goodDraft);
    const gen = await b.post('/api/outreach/generate', { job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    const o = await gen.json();
    expect((await b.post(`/api/outreach/${o.id}/approve`)).status).toBe(200);
    expect((await (await b.fetch('/api/gmail/status')).json()).sending_enabled).toBe(false);
    const send = await b.post(`/api/outreach/${o.id}/send`, { confirm_to: 'priya@acme.com' });
    expect(send.status).toBe(503);
    expect((await send.json()).error.code).toBe('EMAIL_SENDING_DISABLED');
    expect(google.sent).toBe(0);
    expect(await getDb()('email_messages').count({ n: '*' }).first()).toEqual({ n: 0 });
    expect((await getDb()('outreach').where({ id: o.id }).first()).status).toBe('approved');
  });
});
