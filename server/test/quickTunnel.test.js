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
import { proxyRequest, readConfig, __resetKeyCache } from '../../functions/api/[[path]].js';
import { TEAM, OTHER_AUD, makeKey, sign, fakeCerts } from './accessHelpers.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';

/**
 * Quick Tunnel mode: Pages (Access-protected site) → Pages Function (checks the visitor's Access login, adds the shared
 * secret) → https://<random>.trycloudflare.com → cloudflared → Express (checks the shared secret on every request).
 */

const SECRET = crypto.randomBytes(32).toString('base64url');
const TUNNEL_HOST = 'quiet-river-1234.trycloudflare.com';
const PAGES = 'https://project.pages.dev';
const PAGES_AUD = OTHER_AUD;
const PAGES_ENV = { API_ORIGIN: `https://${TUNNEL_HOST}`, CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: PAGES_AUD, PROXY_SHARED_SECRET: SECRET };
const USER_KEY = makeKey('qt-user');
const userToken = (claims = {}) => sign(USER_KEY, { aud: [PAGES_AUD], email: 'me@example.com', ...claims });
const quickApp = (opts = {}) => createApp({ production: true, allowedHosts: [TUNNEL_HOST], access: null, proxySecret: SECRET, ...opts });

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

describe('backend: proxy credential on every request', () => {
  const app = quickApp();
  const host = (r) => r.set('Host', TUNNEL_HOST);

  it('missing credential → 401 on every route, including unknown ones and static paths', async () => {
    for (const p of ['/api/health', '/api/profile', '/api/gmail/status', '/api/nope', '/']) {
      const r = await host(request(app).get(p));
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('PROXY_AUTH_REQUIRED');
    }
    const post = await host(request(app).post('/api/gmail/disconnect')).set('X-Requested-With', 'job-agent');
    expect(post.status).toBe(401);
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
      expect((await host(request(app).get('/api/health')).set(k, v)).status).toBe(401);
    }
    expect((await host(request(app).get(`/api/health?x-proxy-auth=${SECRET}`))).status).toBe(401);
  });

  it('valid credential → served; host, CSRF and forwarded-header rules still apply', async () => {
    const ok = await host(request(app).get('/api/health')).set('X-Proxy-Auth', SECRET);
    expect(ok.status).toBe(200);
    const otherHost = await request(app).get('/api/health').set('Host', 'other-words-99.trycloudflare.com').set('X-Proxy-Auth', SECRET);
    expect(otherHost.body.error.code).toBe('HOST_NOT_ALLOWED'); // exact tunnel host only, no wildcard
    const csrf = await host(request(app).post('/api/settings')).set('X-Proxy-Auth', SECRET).send({});
    expect(csrf.body.error.code).toBe('CSRF_REJECTED');
    expect(app.get('trust proxy')).toBe(false); // X-Forwarded-For is never trusted
  });

  it('production has no localhost bypass', async () => {
    const r = await request(app).get('/api/health').set('Host', 'localhost:4000');
    expect(r.status).toBe(401);
  });

  it('with both proxy secret and Access configured, both are required', async () => {
    const both = createApp({ production: true, allowedHosts: [TUNNEL_HOST], proxySecret: SECRET, access: { teamDomain: TEAM, audiences: ['c'.repeat(64)] }, accessVerifier: { verify: async (t) => { if (t !== 'valid-jwt') throw new AccessTokenError('test'); return {}; } } });
    expect((await host(request(both).get('/api/health'))).status).toBe(401);
    expect((await host(request(both).get('/api/health')).set('X-Proxy-Auth', SECRET)).status).toBe(401); // no Access JWT
    expect((await host(request(both).get('/api/health')).set('Cf-Access-Jwt-Assertion', 'valid-jwt')).status).toBe(401); // no secret
    expect((await host(request(both).get('/api/health')).set('X-Proxy-Auth', SECRET).set('Cf-Access-Jwt-Assertion', 'valid-jwt')).status).toBe(200);
  });

  it('local development is unchanged: no credential needed, Cloudflare traffic refused', async () => {
    const local = createApp();
    expect((await request(local).get('/api/health')).status).toBe(200);
    expect((await request(local).get('/api/health').set('cf-ray', 'x').set('X-Proxy-Auth', SECRET)).status).toBe(403);
  });
});

describe('Pages Function: Quick Tunnel configuration', () => {
  beforeEach(() => __resetKeyCache());
  it('accepts the shared secret alone, a service token alone, or both; refuses weak or half-set credentials', () => {
    expect(readConfig(PAGES_ENV)).toMatchObject({ apiOrigin: `https://${TUNNEL_HOST}`, proxySecret: SECRET, clientId: null });
    expect(readConfig({ ...PAGES_ENV, PROXY_SHARED_SECRET: '', CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 's' })).toMatchObject({ proxySecret: null, clientId: 'id' });
    expect(readConfig({ ...PAGES_ENV, CF_ACCESS_CLIENT_ID: 'id', CF_ACCESS_CLIENT_SECRET: 's' })).toMatchObject({ proxySecret: SECRET, clientId: 'id' });
    for (const e of [{ ...PAGES_ENV, PROXY_SHARED_SECRET: '' }, { ...PAGES_ENV, PROXY_SHARED_SECRET: 'short' }, { ...PAGES_ENV, PROXY_SHARED_SECRET: 'a'.repeat(64) }, { ...PAGES_ENV, CF_ACCESS_CLIENT_ID: 'id' }])
      expect(readConfig(e)).toBe(null);
  });
});

describe('Pages visitor auth + backend proxy auth together (Quick Tunnel)', () => {
  let server;
  let port;
  let tunnelCalls;
  let google;

  /**
   * Simulated Quick Tunnel: https://<random>.trycloudflare.com is public and unauthenticated — it forwards whatever it
   * receives to 127.0.0.1:4000 (only that port), adding Cloudflare's headers. No Access in front.
   */
  const tunnel = async (url, init) => {
    const u = new URL(url);
    if (u.host !== TUNNEL_HOST) throw new Error('only the tunnel URL is reachable');
    const h = Object.fromEntries(new Headers(init?.headers || {}));
    tunnelCalls.push({ path: u.pathname, proxyAuth: h['x-proxy-auth'] === SECRET });
    const headers = { ...h, host: TUNNEL_HOST, 'cf-ray': 'test-ray', 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1, 203.0.113.9' };
    const body = init?.body ? Buffer.from(init.body) : undefined;
    if (body) headers['content-length'] = String(body.length);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: u.pathname + u.search, method: init?.method || 'GET', headers }, (res) => {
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
  const certs = () => fakeCerts([USER_KEY]);
  /** A browser request to the Pages site, signed in through Access unless `token` is null. */
  const browser = (path, init = {}, { token = userToken(), pagesEnv = PAGES_ENV } = {}) => {
    const headers = new Headers(init.headers);
    if (token) headers.set('Cf-Access-Jwt-Assertion', token);
    return proxyRequest(new Request(`${PAGES}${path}`, { ...init, headers }), pagesEnv, { fetch: tunnel, certsFetch: certs() });
  };
  const post = (path, body, opts) => browser(path, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Requested-With': 'job-agent' }, body: JSON.stringify(body ?? {}) }, opts);

  beforeAll(async () => {
    server = http.createServer(quickApp());
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(() => {
    __resetKeyCache();
    tunnelCalls = [];
    google = { sent: 0 };
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@gmail.com', email_verified: true })).toString('base64url')}.y`;
    __setGoogleFetch(async (url, opts) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const p = new URLSearchParams(opts.body);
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
  });
  afterEach(() => __setEmailSendingForTest(null));

  it('signed-in visitor → function adds the secret → backend serves', async () => {
    const r = await browser('/api/health');
    expect(r.status).toBe(200);
    expect(tunnelCalls).toEqual([{ path: '/api/health', proxyAuth: true }]);
  });

  it('anonymous or forged visitors never reach the tunnel', async () => {
    for (const token of [null, 'garbage', userToken({ aud: ['d'.repeat(64)] }), sign(makeKey('qt-user'), { aud: [PAGES_AUD] })]) {
      const r = await browser('/api/profile', {}, { token });
      expect(r.status).toBe(401);
    }
    expect(tunnelCalls).toHaveLength(0);
  });

  it('a client-sent X-Proxy-Auth is discarded and replaced; the secret never reaches the browser', async () => {
    const r = await browser('/api/health', { headers: { 'X-Proxy-Auth': 'attacker-value' } });
    expect(r.status).toBe(200);
    expect(tunnelCalls[0].proxyAuth).toBe(true);
    const text = JSON.stringify([...r.headers]) + (await r.text());
    expect(text).not.toContain(SECRET);
    // even if something upstream echoed it, it is dropped from the response
    const echo = await proxyRequest(new Request(`${PAGES}/api/x`, { headers: { 'Cf-Access-Jwt-Assertion': userToken() } }), PAGES_ENV, {
      fetch: async (_u, init) => new Response('{}', { status: 200, headers: { 'content-type': 'application/json', 'x-proxy-auth': init.headers.get('x-proxy-auth') } }),
      certsFetch: certs(),
    });
    expect(echo.headers.get('x-proxy-auth')).toBe(null);
  });

  it('direct requests to the Quick Tunnel URL are refused without the credential', async () => {
    for (const p of ['/api/health', '/api/profile', '/api/gmail/status', '/api/profile/resumes/1/file']) {
      const r = await tunnel(`https://${TUNNEL_HOST}${p}`);
      expect(r.status).toBe(401);
      expect((await r.json()).error.code).toBe('PROXY_AUTH_REQUIRED');
    }
    // a stolen visitor JWT doesn't help against the backend either
    expect((await tunnel(`https://${TUNNEL_HOST}/api/profile`, { headers: { 'Cf-Access-Jwt-Assertion': userToken() } })).status).toBe(401);
    // forged forwarding headers don't help
    expect((await tunnel(`https://${TUNNEL_HOST}/api/profile`, { headers: { 'X-Forwarded-For': '127.0.0.1', 'X-Forwarded-Host': 'localhost' } })).status).toBe(401);
  });

  it('a secret mismatch between Pages and the laptop is reported clearly (502), not passed through', async () => {
    const r = await browser('/api/health', {}, { pagesEnv: { ...PAGES_ENV, PROXY_SHARED_SECRET: crypto.randomBytes(32).toString('base64url') } });
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe('PROXY_AUTH_REJECTED');
  });

  it('Gmail OAuth: redirect URI on the stable Pages site, callback through the proxy, back to the app', async () => {
    const start = await post('/api/gmail/oauth/start');
    const authUrl = new URL((await start.json()).url);
    expect(authUrl.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send'); // unchanged
    expect(authUrl.searchParams.get('redirect_uri')).toBe(env.GOOGLE_REDIRECT_URI); // from configuration, never the tunnel URL
    expect(authUrl.searchParams.get('redirect_uri')).not.toContain('trycloudflare');
    const cb = await browser(`/api/gmail/oauth/callback?code=good-code&state=${encodeURIComponent(authUrl.searchParams.get('state'))}`);
    expect(cb.status).toBe(302);
    const loc = new URL(cb.headers.get('location'));
    expect(`${loc.origin}${loc.pathname}`).toBe(`${new URL(env.CLIENT_ORIGIN).origin}/settings`);
    expect(loc.searchParams.get('gmail')).toBe('connected');
    expect(loc.host).not.toContain('trycloudflare');
    expect(cb.headers.get('set-cookie')).toBe(null);
    expect((await (await browser('/api/gmail/status')).json()).connected).toBe(true);
    expect(google.sent).toBe(0);
  });

  it('with sending off (the production default), a fully approved send is refused before anything is recorded', async () => {
    __setEmailSendingForTest(false);
    // connect Gmail through the proxy
    const start = await post('/api/gmail/oauth/start');
    const state = new URL((await start.json()).url).searchParams.get('state');
    await browser(`/api/gmail/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`);
    // an approved email to a sendable contact
    const { job, contact } = await seedOutreach();
    getAiProvider().enqueue(goodDraft);
    const gen = await post('/api/outreach/generate', { job_id: job.id, contact_id: contact.id, channel: 'email', message_type: 'recruiter_outreach' });
    const o = await gen.json();
    expect((await post(`/api/outreach/${o.id}/approve`)).status).toBe(200);
    const status = await (await browser('/api/gmail/status')).json();
    expect(status.sending_enabled).toBe(false);
    const send = await post(`/api/outreach/${o.id}/send`, { confirm_to: 'priya@acme.com' });
    expect(send.status).toBe(503);
    expect((await send.json()).error.code).toBe('EMAIL_SENDING_DISABLED');
    expect(google.sent).toBe(0);
    expect(await getDb()('email_messages').count({ n: '*' }).first()).toEqual({ n: 0 });
    expect((await getDb()('outreach').where({ id: o.id }).first()).status).toBe('approved');
  });
});
