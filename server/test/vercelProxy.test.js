/**
 * R1.3: the Vercel Function (api/proxy.js) in front of a Railway-hosted backend.
 *
 * Unit tests cover the Vercel specifics: the rewrite (/api/<path> → /api/proxy?__path=<path>), Vercel's client IP header,
 * the 4.5 MB body cap, timeouts and a backend that sleeps when idle (Railway Free). The chain tests run
 * browser → Vercel Function → simulated Railway edge → the real Express app, with fake Google, and check the same
 * guarantees as the Pages + Quick Tunnel setup: secret never in the browser, session cookie only, CSRF, rate limits per
 * visitor, Gmail OAuth redirect, and resume uploads up to 4 MB. No real network, Gmail or AI call is made.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { __setEmailSendingForTest } from '../src/services/gmail/sendingSwitch.js';
import { env } from '../src/config/env.js';
import { handle, originalRequest, VERCEL_MAX_BODY_BYTES, vercelPlatform } from '../../api/proxy.js';
import { SESSION_COOKIE } from '../../functions/api/[[path]].js';
import { TEST_AUTH, TEST_PASSWORD } from './authHelpers.js';

const SECRET = crypto.randomBytes(32).toString('base64url');
const RAILWAY_HOST = 'job-agent-api-production.up.railway.app';
const VERCEL = 'https://job-agent.vercel.app';
const VERCEL_ENV = { API_ORIGIN: `https://${RAILWAY_HOST}`, PROXY_SHARED_SECRET: SECRET };
const railwayApp = (opts = {}) => createApp({ production: true, allowedHosts: [RAILWAY_HOST], access: null, proxySecret: SECRET, auth: TEST_AUTH, clientOrigin: VERCEL, ...opts });
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
/** How Vercel's rewrite (vercel.json) hands a request to the function. */
const rewritten = (p) => {
  const u = new URL(p, VERCEL);
  const q = new URLSearchParams(u.search);
  q.set('__path', u.pathname.replace(/^\/api\//, ''));
  return `${VERCEL}/api/proxy?${q}`;
};

/** Records what the function sends upstream and answers with `reply(url, init, n)`. */
function recorder(reply = () => json({ ok: true })) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: init.method, headers: Object.fromEntries(init.headers), body: init.body, signal: init.signal });
    return reply(url, init, calls.length);
  };
  fn.calls = calls;
  return fn;
}
const call = (req, fetchImpl, extra = {}) => handle(req, { env: VERCEL_ENV, fetch: fetchImpl, ...extra, platform: { coldStart: { retryMs: 1 }, ...extra.platform } });

describe('Vercel function: routing', () => {
  it('rebuilds the original /api path and query from the rewrite, dropping __path', () => {
    expect(new URL(originalRequest(new Request(`${VERCEL}/api/proxy?__path=profile/resumes&limit=5`)).url).toString()).toBe(`${VERCEL}/api/profile/resumes?limit=5`);
    expect(new URL(originalRequest(new Request(`${VERCEL}/api/proxy?__path=`)).url).pathname).toBe('/api/');
    // If the platform passes the original URL instead, it is used as it is.
    expect(new URL(originalRequest(new Request(`${VERCEL}/api/jobs?x=1&__path=jobs`)).url).toString()).toBe(`${VERCEL}/api/jobs?x=1`);
  });

  it('a path that tries to leave /api/ never reaches the backend', async () => {
    for (const p of ['../../etc/passwd', '..%2F..%2Fadmin', '%2e%2e/%2e%2e/x', '/../../x', '..', 'a/../../b']) {
      const f = recorder();
      const r = await call(new Request(`${VERCEL}/api/proxy?__path=${p}`), f);
      expect([p, r.status]).toEqual([p, 404]);
      expect(f.calls, p).toHaveLength(0);
    }
  });

  it('the target origin is fixed by API_ORIGIN; only path and query come from the request', async () => {
    const f = recorder();
    await call(new Request(rewritten('/api/jobs?status=open'), { headers: { host: 'evil.example' } }), f);
    expect(f.calls[0].url).toBe(`https://${RAILWAY_HOST}/api/jobs?status=open`);
  });

  it('fails closed without API_ORIGIN or with a weak secret', async () => {
    for (const e of [{}, { API_ORIGIN: VERCEL_ENV.API_ORIGIN }, { ...VERCEL_ENV, PROXY_SHARED_SECRET: 'short' }, { ...VERCEL_ENV, API_ORIGIN: `http://${RAILWAY_HOST}` }]) {
      const f = recorder();
      const r = await handle(new Request(rewritten('/api/health')), { env: e, fetch: f });
      expect(r.status).toBe(503);
      expect(f.calls).toHaveLength(0);
    }
  });
});

describe('Vercel function: headers, cookies, client IP and size', () => {
  it("sends the secret and Vercel's x-real-ip upstream; browser-sent proxy headers and other cookies are dropped", async () => {
    const f = recorder();
    const headers = {
      'x-real-ip': '203.0.113.7',
      'cf-connecting-ip': '198.51.100.99', // not Vercel's header: ignored here
      'x-proxy-auth': 'forged',
      'x-proxy-client-ip': '127.0.0.1',
      cookie: `other=1; ${SESSION_COOKIE}=${'a'.repeat(43)}.${'b'.repeat(43)}; _vercel_jwt=x`,
      authorization: 'Bearer x',
    };
    await call(new Request(rewritten('/api/auth/session'), { headers }), f);
    const up = f.calls[0].headers;
    expect(up['x-proxy-auth']).toBe(SECRET);
    expect(up['x-proxy-client-ip']).toBe('203.0.113.7');
    expect(up.cookie).toBe(`${SESSION_COOKIE}=${'a'.repeat(43)}.${'b'.repeat(43)}`);
    expect(up.authorization).toBeUndefined();
    expect(vercelPlatform.clientIp(new Request(VERCEL, { headers: { 'x-real-ip': 'not an ip' } }))).toBe(null);
  });

  it('writes must come from this site', async () => {
    for (const origin of [null, 'https://evil.example', 'https://job-agent-git-branch.vercel.app']) {
      const f = recorder();
      const headers = origin ? { origin } : {};
      const r = await call(new Request(rewritten('/api/jobs'), { method: 'POST', headers, body: '{}' }), f);
      expect(r.status).toBe(403);
      expect(f.calls).toHaveLength(0);
    }
  });

  it("refuses bodies over Vercel's 4.5 MB before calling the backend", async () => {
    expect(VERCEL_MAX_BODY_BYTES).toBe(4.5 * 1024 * 1024);
    const f = recorder();
    const big = new Uint8Array(VERCEL_MAX_BODY_BYTES + 1);
    const r = await call(new Request(rewritten('/api/profile/resumes'), { method: 'POST', headers: { origin: VERCEL }, body: big }), f);
    expect(r.status).toBe(413);
    expect(f.calls).toHaveLength(0);
  });

  it('never returns the secret, other cookies or a cookie with a Domain', async () => {
    const f = recorder(() => {
      const h = new Headers({ 'content-type': 'application/json', 'x-proxy-auth': SECRET });
      h.append('set-cookie', `${SESSION_COOKIE}=v; Path=/; HttpOnly; Secure; SameSite=Lax`);
      h.append('set-cookie', 'tracker=1; Path=/');
      h.append('set-cookie', `${SESSION_COOKIE}=w; Domain=vercel.app; Path=/`);
      return new Response('{}', { status: 200, headers: h });
    });
    const r = await call(new Request(rewritten('/api/auth/session')), f);
    expect(r.headers.get('x-proxy-auth')).toBe(null);
    expect(r.headers.getSetCookie()).toEqual([`${SESSION_COOKIE}=v; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it('a redirect to the API host is rewritten to this site (Gmail OAuth)', async () => {
    const f = recorder(() => new Response(null, { status: 302, headers: { location: `https://${RAILWAY_HOST}/settings?gmail=connected` } }));
    const r = await call(new Request(rewritten('/api/gmail/oauth/callback?code=c&state=s')), f);
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${VERCEL}/settings?gmail=connected`);
  });
});

describe('Vercel function: a backend that sleeps (Railway Free) and timeouts', () => {
  const edge502 = () => new Response('<html>Application failed to respond</html>', { status: 502, headers: { 'content-type': 'text/html' } });

  it('a GET that meets the edge while the backend wakes is retried once', async () => {
    const f = recorder((_u, _i, n) => (n === 1 ? edge502() : json({ status: 'ok' })));
    const r = await call(new Request(rewritten('/api/auth/session')), f);
    expect(r.status).toBe(200);
    expect(f.calls).toHaveLength(2);
  });

  it('a connection error on a GET is retried once too; a second failure says the API is starting', async () => {
    const f = recorder(() => {
      throw new TypeError('fetch failed');
    });
    const r = await call(new Request(rewritten('/api/jobs')), f);
    expect(f.calls).toHaveLength(2);
    expect(r.status).toBe(503);
    expect((await r.json()).error.code).toBe('API_STARTING');
  });

  it('a write is never retried: one attempt, then 503 API_STARTING', async () => {
    for (const reply of [edge502, () => Promise.reject(new TypeError('fetch failed'))]) {
      const f = recorder(reply);
      const r = await call(new Request(rewritten('/api/outreach/1/send'), { method: 'POST', headers: { origin: VERCEL }, body: '{}' }), f);
      expect(f.calls).toHaveLength(1);
      expect(r.status).toBe(503);
      expect((await r.json()).error.code).toBe('API_STARTING');
    }
  });

  it("the app's own JSON errors pass through unchanged (they are not the platform's)", async () => {
    const f = recorder(() => json({ error: { code: 'EMAIL_SENDING_DISABLED', message: 'x' } }, 503));
    const r = await call(new Request(rewritten('/api/outreach/1/send'), { method: 'POST', headers: { origin: VERCEL }, body: '{}' }), f);
    expect(f.calls).toHaveLength(1);
    expect((await r.json()).error.code).toBe('EMAIL_SENDING_DISABLED');
  });

  it('a backend that does not answer in time gives 504 API_TIMEOUT and is not retried', async () => {
    const f = recorder(
      (_u, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        })
    );
    for (const method of ['GET', 'POST']) {
      f.calls.length = 0;
      const r = await call(new Request(rewritten('/api/jobs'), { method, headers: { origin: VERCEL }, ...(method === 'POST' ? { body: '{}' } : {}) }), f, { platform: { timeoutMs: 20 } });
      expect(r.status).toBe(504);
      expect((await r.json()).error.code).toBe('API_TIMEOUT');
      expect(f.calls).toHaveLength(1);
    }
    expect(vercelPlatform.timeoutMs).toBeLessThan(60_000); // below maxDuration in vercel.json
  });
});

/** Simulated Railway edge: TLS ends here; it forwards to the container with its own Host and X-Forwarded-For. */
function makeRailway(getPort, state = { asleep: false, log: [] }) {
  const fn = async (url, init) => {
    const u = new URL(url);
    if (u.host !== RAILWAY_HOST) throw new Error('only the Railway service URL is reachable');
    if (state.asleep) {
      state.asleep = false; // this request wakes it; the edge answers 502 meanwhile
      return new Response('Application failed to respond', { status: 502, headers: { 'content-type': 'text/html' } });
    }
    const h = Object.fromEntries(new Headers(init?.headers || {}));
    state.log.push({ path: u.pathname, proxyAuth: h['x-proxy-auth'] === SECRET, clientIp: h['x-proxy-client-ip'] });
    const headers = { ...h, host: RAILWAY_HOST, 'x-forwarded-for': '100.64.0.2', 'x-forwarded-proto': 'https' };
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
  fn.state = state;
  return fn;
}

/** A minimal browser on the Vercel site: cookie jar, Origin and CSRF token on writes, Vercel's x-real-ip. */
function makeBrowser(railway, { ip = '198.51.100.20' } = {}) {
  const b = { jar: new Map(), csrf: null };
  b.fetch = async (p, init = {}) => {
    const headers = new Headers(init.headers);
    if (b.jar.size) headers.set('cookie', [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const method = init.method || 'GET';
    if (method !== 'GET') {
      headers.set('Origin', VERCEL);
      headers.set('X-Requested-With', 'job-agent');
      if (b.csrf) headers.set('X-CSRF-Token', b.csrf);
    }
    headers.set('x-real-ip', ip); // set by Vercel's edge
    const r = await handle(new Request(rewritten(p), { ...init, method, headers }), { env: VERCEL_ENV, fetch: railway, platform: { coldStart: { retryMs: 1 } } });
    for (const c of r.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(';').map((s) => s.trim());
      const i = pair.indexOf('=');
      const [name, value] = [pair.slice(0, i), pair.slice(i + 1)];
      if (attrs.some((a) => /^max-age=0$/i.test(a)) || !value) b.jar.delete(name);
      else b.jar.set(name, value);
    }
    return r;
  };
  b.post = (p, body) => b.fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  b.login = async (password = TEST_PASSWORD) => {
    const r = await b.post('/api/auth/login', { password });
    if (r.ok) b.csrf = (await r.clone().json()).csrfToken;
    return r;
  };
  return b;
}

describe('Browser → Vercel Function → Railway → Express, end to end', () => {
  let server;
  let port;
  const railway = makeRailway(() => port);

  beforeAll(async () => {
    server = http.createServer(railwayApp({ loginLimit: { perClient: 3, global: 6 } }));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    railway.state.log.length = 0;
  });

  it('signed out: every data endpoint is refused by the backend; the secret is always sent', async () => {
    const b = makeBrowser(railway);
    expect(await (await b.fetch('/api/auth/session')).json()).toEqual({ required: true, authenticated: false });
    for (const p of ['/api/health', '/api/profile/resumes', '/api/gmail/status', '/api/system/ai/health']) expect((await b.fetch(p)).status, p).toBe(401);
    expect(railway.state.log.every((c) => c.proxyAuth)).toBe(true);
  });

  it('sign in gives a host-only, HttpOnly, Secure session cookie; writes need the CSRF token', async () => {
    const b = makeBrowser(railway, { ip: '198.51.100.40' });
    const r = await b.login();
    expect(r.status).toBe(200);
    const cookie = r.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).not.toMatch(/Domain=/i);
    expect((await b.fetch('/api/health')).status).toBe(200);
    const csrf = b.csrf;
    b.csrf = null;
    expect((await b.post('/api/jobs', { title: 'x' })).status).toBe(403);
    b.csrf = csrf;
  });

  it("sign-in rate limits are per visitor, keyed by Vercel's client IP", async () => {
    const a = makeBrowser(railway, { ip: '198.51.100.51' });
    for (let i = 0; i < 3; i++) expect((await a.login('nope nope nope')).status).toBe(401);
    expect((await a.login()).status).toBe(429);
    expect(railway.state.log.filter((c) => c.path === '/api/auth/login').every((c) => c.clientIp === '198.51.100.51')).toBe(true);
    expect((await makeBrowser(railway, { ip: '198.51.100.52' }).login()).status).toBe(200);
  });

  it('resumes: a 4 MB upload fits through Vercel and the backend; larger is refused, never truncated', async () => {
    const b = makeBrowser(railway, { ip: '198.51.100.60' });
    await b.login();
    const exact = Buffer.alloc(4 * 1024 * 1024, 'Synthetic resume line for size testing.\n');
    const form = new FormData();
    form.append('resume', new File([exact], 'resume.txt', { type: 'text/plain' }));
    const encoded = new Uint8Array(await new Response(form).arrayBuffer());
    expect(encoded.byteLength).toBeLessThan(4_500_000); // the multipart overhead is small: under 4.5 MB even read as decimal
    const up = await b.fetch('/api/profile/resumes', { method: 'POST', body: form });
    expect(up.status).toBe(201);
    const { id } = await up.json();
    const back = Buffer.from(await (await b.fetch(`/api/profile/resumes/${id}/file`)).arrayBuffer());
    expect(back.equals(exact)).toBe(true);

    const over = new FormData();
    over.append('resume', new File([Buffer.concat([exact, Buffer.from('x')])], 'resume.txt', { type: 'text/plain' }));
    const r = await b.fetch('/api/profile/resumes', { method: 'POST', body: over });
    expect(r.status).toBe(413);
    expect((await r.json()).error).toEqual({ code: 'LIMIT_FILE_SIZE', message: 'File too large. Resumes can be up to 4 MB.' });
    const list = await (await b.fetch('/api/profile/resumes')).json();
    expect(list.map((x) => x.size_bytes)).toEqual([exact.length]); // nothing stored for the refused file
    fs.rmSync(path.join(env.UPLOAD_PATH, 'resumes'), { recursive: true, force: true });
  });

  it('a sleeping backend: the first GET wakes it and still succeeds; a write while it sleeps fails cleanly without running', async () => {
    const b = makeBrowser(railway, { ip: '198.51.100.70' });
    await b.login();
    railway.state.asleep = true;
    expect((await b.fetch('/api/health')).status).toBe(200);
    railway.state.asleep = true;
    const before = railway.state.log.length;
    const w = await b.post('/api/jobs', { title: 'Synthetic', company: 'Synthetic Co' });
    expect(w.status).toBe(503);
    expect((await w.json()).error.code).toBe('API_STARTING');
    expect(railway.state.log.length).toBe(before); // the write never reached the app
  });
});

describe('Gmail OAuth through Vercel and Railway (fake Google)', () => {
  let server;
  let port;
  const railway = makeRailway(() => port);
  const google = { calls: [] };

  beforeAll(async () => {
    server = http.createServer(railwayApp());
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'synthetic@example.test', email_verified: true })).toString('base64url')}.y`;
    __setGoogleFetch(async (url, opts) => {
      google.calls.push(url);
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const p = new URLSearchParams(opts.body);
        if (p.get('code') !== 'good-code' || !p.get('code_verifier')) return json({ error: 'invalid_grant' }, 400);
        return json({ access_token: 'at', refresh_token: 'rt-synthetic', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send', id_token: idToken });
      }
      throw new Error(`unexpected ${url}`);
    });
    gmailService.__resetCache();
  });
  afterAll(() => new Promise((r) => server.close(r)));
  afterEach(() => __setEmailSendingForTest(null));

  it('connect: scopes unchanged, the callback keeps the session and lands on the app; sending stays off', async () => {
    const b = makeBrowser(railway, { ip: '198.51.100.80' });
    await b.login();
    const start = await b.post('/api/gmail/oauth/start');
    const authUrl = new URL((await start.json()).url);
    expect(authUrl.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send');
    expect(authUrl.searchParams.get('redirect_uri')).toBe(env.GOOGLE_REDIRECT_URI);
    expect(authUrl.searchParams.get('redirect_uri')).not.toContain('railway.app');
    const before = b.jar.get(SESSION_COOKIE);
    const cb = await b.fetch(`/api/gmail/oauth/callback?code=good-code&state=${encodeURIComponent(authUrl.searchParams.get('state'))}`);
    expect(cb.status).toBe(302);
    const loc = new URL(cb.headers.get('location'));
    expect(loc.searchParams.get('gmail')).toBe('connected');
    expect(loc.host).not.toContain('railway.app');
    expect(b.jar.get(SESSION_COOKIE)).toBe(before);
    __setEmailSendingForTest(false);
    const status = await (await b.fetch('/api/gmail/status')).json();
    expect(status).toMatchObject({ connected: true, sending_enabled: false });
    expect(JSON.stringify(status)).not.toContain('rt-synthetic');
    expect(google.calls.every((u) => u.startsWith('https://oauth2.googleapis.com/token'))).toBe(true); // no Gmail API call
  });
});
