import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { createAccessVerifier } from '../src/middleware/cloudflareAccess.js';
import { __setGoogleFetch } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { env } from '../src/config/env.js';
import { proxyRequest as rawProxy, readConfig, onRequest, __resetKeyCache } from '../../functions/api/[[path]].js';
import { TEAM, AUD, OTHER_AUD, makeKey, sign, fakeCerts } from './accessHelpers.js';
import { TEST_AUTH, TEST_PASSWORD } from './authHelpers.js';

/**
 * The Cloudflare Pages Function (functions/api/[[path]].js), tested with Node's Request/Response, in the OPTIONAL
 * Cloudflare Access configuration (Part B: named tunnel + service token). The free setup (password sign-in + shared
 * secret, no Access) is covered by quickTunnel.test.js and passwordAuth.test.js.
 * The last block runs the whole chain: browser → proxy → (simulated Cloudflare Access at the API hostname, which checks
 * the service token and adds a signed JWT) → the real Express app → back, through the Gmail OAuth redirect flow.
 */

const PAGES = 'https://app.example.com';
const PAGES_AUD = OTHER_AUD; // the Access app protecting the site (the API app uses AUD)
const ENV = { API_ORIGIN: 'https://api.example.com', CF_ACCESS_CLIENT_ID: 'id-123.access', CF_ACCESS_CLIENT_SECRET: 'server-side-secret', CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: PAGES_AUD };
const USER_KEY = makeKey('user-key');
const userToken = (claims = {}) => sign(USER_KEY, { aud: [PAGES_AUD], type: 'app', email: 'me@example.com', ...claims });
let certs = fakeCerts([USER_KEY]);
beforeEach(() => {
  __resetKeyCache();
  certs = fakeCerts([USER_KEY]);
});
/** A signed-in visitor (Access adds Cf-Access-Jwt-Assertion on the Pages site); browsers send Origin on writes. */
const signedIn = (req, token = userToken()) => {
  const h = new Headers(req.headers);
  h.set('Cf-Access-Jwt-Assertion', token);
  if (!['GET', 'HEAD'].includes(req.method) && !h.has('origin')) h.set('Origin', new URL(req.url).origin);
  return new Request(req, { headers: h });
};
const proxyRequest = (req, e, f) => rawProxy(signedIn(req), e, { fetch: f, certsFetch: certs });

/** Records what the proxy sends upstream and answers with `reply`. */
function recorder(reply = () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, method: init.method, headers: Object.fromEntries(init.headers), body: init.body, redirect: init.redirect });
    return reply(url, init);
  };
  fn.calls = calls;
  return fn;
}

describe('Pages proxy: configuration', () => {
  it('fails closed when configuration is missing or unsafe', async () => {
    const bad = [
      {},
      { ...ENV, API_ORIGIN: '' },
      { ...ENV, CF_ACCESS_CLIENT_SECRET: '' },
      { ...ENV, API_ORIGIN: 'http://api.example.com' },
      { ...ENV, API_ORIGIN: 'https://user:pw@api.example.com' },
      { ...ENV, API_ORIGIN: 'https://api.example.com/base' },
      { ...ENV, API_ORIGIN: 'https://api.example.com/?x=1' },
      { ...ENV, API_ORIGIN: 'not a url' },
      { ...ENV, CF_ACCESS_TEAM_DOMAIN: '' },
      { ...ENV, CF_ACCESS_AUD: '' },
    ];
    for (const e of bad) {
      const f = recorder();
      const r = await rawProxy(new Request(`${PAGES}/api/health`), e, { fetch: f, certsFetch: certs });
      expect(r.status).toBe(503);
      expect((await r.json()).error.code).toBe('PROXY_NOT_CONFIGURED');
      expect(f.calls).toHaveLength(0);
    }
    expect(readConfig(ENV)).toEqual({ apiOrigin: 'https://api.example.com', clientId: 'id-123.access', clientSecret: 'server-side-secret', proxySecret: null, access: { teamDomain: TEAM, audiences: [PAGES_AUD] } });
    // Access is optional, but if configured it must be complete and well-formed.
    for (const e of [{ ...ENV, CF_ACCESS_TEAM_DOMAIN: '' }, { ...ENV, CF_ACCESS_TEAM_DOMAIN: 'evil.example.com' }, { ...ENV, CF_ACCESS_AUD: '' }, { ...ENV, CF_ACCESS_AUD: 'short' }]) expect(readConfig(e)).toBe(null);
    expect(readConfig({ ...ENV, CF_ACCESS_TEAM_DOMAIN: '', CF_ACCESS_AUD: '' }).access).toBe(null);
  });

  it('refuses to proxy to itself', async () => {
    const r = await proxyRequest(new Request('https://api.example.com/api/health'), ENV, recorder());
    expect(r.status).toBe(503);
  });

  it('only handles /api paths', async () => {
    const f = recorder();
    expect((await proxyRequest(new Request(`${PAGES}/apiary`), ENV, f)).status).toBe(404);
    expect((await proxyRequest(new Request(`${PAGES}/other`), ENV, f)).status).toBe(404);
    expect(f.calls).toHaveLength(0);
  });
});

describe('Pages proxy: when Access is configured, the visitor must also be signed in through Access', () => {
  const call = (headers = {}) => {
    const f = recorder();
    return rawProxy(new Request(`${PAGES}/api/profile`, { headers }), ENV, { fetch: f, certsFetch: certs }).then((r) => ({ r, f }));
  };
  it('accepts a valid Access token (header or CF_Authorization cookie) and fetches keys only from the team domain', async () => {
    const a = await call({ 'Cf-Access-Jwt-Assertion': userToken() });
    expect(a.r.status).toBe(200);
    const b = await call({ Cookie: `theme=dark; CF_Authorization=${userToken()}` });
    expect(b.r.status).toBe(200);
    expect(b.f.calls[0].headers.cookie).toBeUndefined(); // the cookie is checked, never forwarded
    expect(certs.state.calls.every((c) => c.url === `https://${TEAM}/cdn-cgi/access/certs` && c.redirect === 'error')).toBe(true);
  });
  it('refuses anonymous, forged, expired, not-yet-valid and wrong-audience tokens without contacting the API', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const [h, p] = userToken().split('.');
    const cases = [
      {},
      { 'Cf-Access-Jwt-Assertion': 'garbage' },
      { 'Cf-Access-Jwt-Assertion': `${h}.${p}.${'A'.repeat(342)}` },
      { 'Cf-Access-Jwt-Assertion': sign(makeKey('user-key'), { aud: [PAGES_AUD] }) }, // same kid, other key
      { 'Cf-Access-Jwt-Assertion': userToken({ aud: [AUD] }) }, // the API app's audience
      { 'Cf-Access-Jwt-Assertion': userToken({ iss: 'https://other.cloudflareaccess.com' }) },
      { 'Cf-Access-Jwt-Assertion': userToken({ exp: nowSec - 120 }) },
      { 'Cf-Access-Jwt-Assertion': userToken({ exp: undefined }) },
      { 'Cf-Access-Jwt-Assertion': userToken({ nbf: nowSec + 600 }) },
      { 'Cf-Access-Jwt-Assertion': userToken({ iat: nowSec + 600 }) },
      { 'Cf-Access-Jwt-Assertion': `${Buffer.from('{"alg":"none","kid":"user-key"}').toString('base64url')}.${p}.x` },
    ];
    for (const headers of cases) {
      const { r, f } = await call(headers);
      expect(r.status).toBe(401);
      expect((await r.json()).error.code).toBe('ACCESS_REQUIRED');
      expect(f.calls).toHaveLength(0);
    }
  });
  it('picks up a rotated signing key', async () => {
    const NEW = makeKey('user-key-2');
    certs.state.keys = [USER_KEY];
    expect((await call({ 'Cf-Access-Jwt-Assertion': userToken() })).r.status).toBe(200);
    certs.state.keys = [USER_KEY, NEW];
    let t = Date.now() + 31_000;
    const r = await rawProxy(new Request(`${PAGES}/api/x`, { headers: { 'Cf-Access-Jwt-Assertion': sign(NEW, { aud: [PAGES_AUD] }) } }), ENV, { fetch: recorder(), certsFetch: certs, now: () => t });
    expect(r.status).toBe(200);
  });
});

describe('Pages proxy: requests', () => {
  it('forwards to the configured origin only; the client cannot choose the target', async () => {
    const f = recorder();
    await proxyRequest(new Request(`${PAGES}/api/jobs?API_ORIGIN=https://evil.example&x=1`, { headers: { 'X-Api-Origin': 'https://evil.example', Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' } }), ENV, f);
    expect(f.calls[0].url).toBe('https://api.example.com/api/jobs?API_ORIGIN=https://evil.example&x=1');
    // dot-segments that normalise outside /api are refused, not forwarded
    expect((await proxyRequest(new Request(`${PAGES}/api/../api/%2e%2e/health`), ENV, f)).status).toBe(404);
    expect(f.calls).toHaveLength(1);
    // a protocol-relative-looking path stays on the configured origin
    await proxyRequest(new Request(`${PAGES}/api//evil.example/x`), ENV, f);
    expect(f.calls[1].url).toBe('https://api.example.com/api//evil.example/x');
  });

  it('strips client-sent credentials, cookies and forwarding headers, then adds the server-side service token', async () => {
    const f = recorder();
    await proxyRequest(
      new Request(`${PAGES}/api/profile`, {
        headers: {
          Cookie: 'CF_Authorization=user-session; other=1',
          'CF-Access-Client-Id': 'attacker-id',
          'CF-Access-Client-Secret': 'attacker-secret',
          'Cf-Access-Jwt-Assertion': 'forged.jwt.value',
          'Cf-Access-Authenticated-User-Email': 'someone@example.com',
          Authorization: 'Bearer x',
          'X-Forwarded-For': '1.2.3.4',
          'CF-Connecting-IP': '1.2.3.4',
          Accept: 'application/json',
          'X-Requested-With': 'job-agent',
        },
      }),
      ENV,
      f
    );
    const h = f.calls[0].headers;
    expect(h['cf-access-client-id']).toBe('id-123.access');
    expect(h['cf-access-client-secret']).toBe('server-side-secret');
    for (const gone of ['cookie', 'cf-access-jwt-assertion', 'cf-access-authenticated-user-email', 'authorization', 'x-forwarded-for', 'cf-connecting-ip', 'host', 'x-forwarded-host']) expect(h[gone]).toBeUndefined();
    expect(h.accept).toBe('application/json');
    expect(h['x-requested-with']).toBe('job-agent');
    expect(f.calls[0].redirect).toBe('manual');
  });

  it('passes methods and bodies through, including binary multipart uploads, and limits size', async () => {
    const f = recorder();
    const form = new FormData();
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x10]);
    form.append('resume', new Blob([bytes], { type: 'application/pdf' }), 'cv.pdf');
    const req = new Request(`${PAGES}/api/profile/resumes`, { method: 'POST', body: form, headers: { 'X-Requested-With': 'job-agent' } });
    const sentType = req.headers.get('content-type');
    const sentBody = new Uint8Array(await req.clone().arrayBuffer());
    await proxyRequest(req, ENV, f);
    expect(f.calls[0].method).toBe('POST');
    expect(f.calls[0].headers['content-type']).toBe(sentType); // multipart boundary preserved
    expect(new Uint8Array(f.calls[0].body)).toEqual(sentBody);
    await proxyRequest(new Request(`${PAGES}/api/outreach/1`, { method: 'DELETE' }), ENV, f);
    expect(f.calls[1].method).toBe('DELETE');
    const big = await proxyRequest(new Request(`${PAGES}/api/profile/import`, { method: 'POST', body: new Uint8Array(6 * 1024 * 1024 + 1) }), ENV, f);
    expect(big.status).toBe(413);
    expect(f.calls).toHaveLength(2);
  });

  it('reports an unreachable API without leaking details', async () => {
    const r = await proxyRequest(new Request(`${PAGES}/api/health`), ENV, async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.1');
    });
    expect(r.status).toBe(502);
    const body = await r.json();
    expect(body.error.code).toBe('API_UNREACHABLE');
    expect(JSON.stringify(body)).not.toContain('10.0.0.1');
  });
});

describe('Pages proxy: responses', () => {
  const reply = (status, headers, body = null) => recorder(() => new Response(body, { status, headers }));

  it('passes redirects through unfollowed with their Location', async () => {
    const r = await proxyRequest(new Request(`${PAGES}/api/gmail/oauth/callback?code=c&state=s`), ENV, reply(302, { location: `${PAGES}/settings?gmail=connected` }));
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe(`${PAGES}/settings?gmail=connected`);
  });

  it('keeps the browser on this site when the API redirects to its own hostname', async () => {
    const r = await proxyRequest(new Request(`${PAGES}/api/x`), ENV, reply(302, { location: 'https://api.example.com/settings?gmail=connected#t' }));
    expect(r.headers.get('location')).toBe(`${PAGES}/settings?gmail=connected#t`);
    const rel = await proxyRequest(new Request(`${PAGES}/api/x`), ENV, reply(302, { location: '/settings' }));
    expect(rel.headers.get('location')).toBe(`${PAGES}/settings`); // relative → resolved on this site
  });

  it('treats an Access login redirect or HTML 401/403 as rejected proxy credentials', async () => {
    const login = await proxyRequest(new Request(`${PAGES}/api/x`), ENV, reply(302, { location: 'https://testteam.cloudflareaccess.com/cdn-cgi/access/login/api.example.com' }));
    expect(login.status).toBe(502);
    expect((await login.json()).error.code).toBe('ACCESS_PROXY_UNAUTHORIZED');
    const html = await proxyRequest(new Request(`${PAGES}/api/x`), ENV, reply(403, { 'content-type': 'text/html' }, '<html>Forbidden</html>'));
    expect(html.status).toBe(502);
    // the API's own JSON 401/403 are passed through unchanged
    const own = await proxyRequest(new Request(`${PAGES}/api/x`), ENV, reply(403, { 'content-type': 'application/json' }, '{"error":{"code":"CSRF_REJECTED"}}'));
    expect(own.status).toBe(403);
  });

  it('drops Set-Cookie and hop-by-hop headers, keeps the rest, and marks responses private', async () => {
    const r = await proxyRequest(
      new Request(`${PAGES}/api/x`),
      ENV,
      reply(200, { 'content-type': 'application/json', 'set-cookie': 'CF_Authorization=api-host-cookie; Domain=api.example.com', connection: 'keep-alive', 'x-request-id': 'abc', 'content-disposition': 'attachment; filename="cv.pdf"' }, '{}')
    );
    expect(r.headers.get('set-cookie')).toBe(null);
    expect(r.headers.get('connection')).toBe(null);
    expect(r.headers.get('x-request-id')).toBe('abc');
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="cv.pdf"');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });

  it('exports the Pages handler', async () => {
    const r = await onRequest({ request: new Request(`${PAGES}/api/health`), env: {} }); // fails closed before any fetch
    expect(r.status).toBe(503);
  });
});

describe('Pages proxy → Access → API: full Gmail OAuth flow', () => {
  const KEY = makeKey('flow-key');
  const API_HOST = 'api.example.com';
  let server;
  let port;
  let edgeCalls;
  let google;

  /** Simulated Cloudflare edge for the API hostname: Access checks the service token, then adds its signed JWT. */
  const edge = async (url, init) => {
    const u = new URL(url);
    const h = Object.fromEntries(init.headers);
    edgeCalls.push({ path: u.pathname, hadToken: h['cf-access-client-id'] === ENV.CF_ACCESS_CLIENT_ID });
    if (h['cf-access-client-id'] !== ENV.CF_ACCESS_CLIENT_ID || h['cf-access-client-secret'] !== ENV.CF_ACCESS_CLIENT_SECRET) {
      return new Response(null, { status: 302, headers: { location: `https://${TEAM}/cdn-cgi/access/login/${API_HOST}` } });
    }
    const headers = { ...h, host: API_HOST, 'cf-access-jwt-assertion': sign(KEY), 'cf-ray': 'test' };
    delete headers['cf-access-client-id'];
    delete headers['cf-access-client-secret'];
    const body = init.body ? Buffer.from(init.body) : undefined;
    if (body) headers['content-length'] = String(body.length);
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: u.pathname + u.search, method: init.method, headers }, (res) => {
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
  // A tiny browser: keeps the session cookie the site sets and the CSRF token from sign-in.
  let jar = '';
  let csrf = '';
  const viaProxy = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    if (jar && !headers.has('cookie')) headers.set('cookie', jar);
    if (csrf && init.method && init.method !== 'GET') headers.set('X-CSRF-Token', csrf);
    const r = await proxyRequest(new Request(`${PAGES}${path}`, { ...init, headers }), ENV, edge);
    const set = r.headers.getSetCookie().find((c) => c.startsWith('__Host-jsa_session='));
    if (set) jar = set.split(';')[0];
    return r;
  };
  const post = (path, body) => viaProxy(path, { method: 'POST', headers: { 'content-type': 'application/json', 'X-Requested-With': 'job-agent' }, body: JSON.stringify(body ?? {}) });

  beforeAll(async () => {
    const app = createApp({ production: true, allowedHosts: [API_HOST], proxySecret: null, auth: TEST_AUTH, clientOrigin: PAGES, access: { teamDomain: TEAM, audiences: [AUD] }, accessVerifier: createAccessVerifier({ teamDomain: TEAM, audiences: [AUD], fetchImpl: fakeCerts([KEY]) }) });
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  beforeEach(async () => {
    edgeCalls = [];
    jar = '';
    csrf = '';
    const login = await post('/api/auth/login', { password: TEST_PASSWORD });
    expect(login.status).toBe(200);
    csrf = (await login.json()).csrfToken;
    expect(jar).toMatch(/^__Host-jsa_session=/);
    const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@gmail.com', email_verified: true })).toString('base64url')}.y`;
    google = { sent: 0 };
    __setGoogleFetch(async (url, opts) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        const p = new URLSearchParams(opts.body);
        if (p.get('grant_type') === 'authorization_code') {
          if (p.get('code') !== 'good-code' || !p.get('code_verifier')) return Response.json({ error: 'invalid_grant' }, { status: 400 });
          return Response.json({ access_token: 'at', refresh_token: 'rt-secret', expires_in: 3600, scope: 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send', id_token: idToken });
        }
        return Response.json({ access_token: 'at2', expires_in: 3600 });
      }
      if (url.startsWith('https://gmail.googleapis.com')) google.sent++;
      throw new Error(`unexpected ${url}`);
    });
    gmailService.__resetCache();
  });

  it('connects Gmail end to end and redirects back to the app', async () => {
    const start = await post('/api/gmail/oauth/start');
    expect(start.status).toBe(200);
    const authUrl = new URL((await start.json()).url);
    expect(authUrl.origin).toBe('https://accounts.google.com');
    expect(authUrl.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/gmail.send'); // unchanged
    expect(authUrl.searchParams.get('redirect_uri')).toBe(env.GOOGLE_REDIRECT_URI);
    const state = authUrl.searchParams.get('state');

    // Google sends the browser back to <site>/api/gmail/oauth/callback?code=…&state=…
    const cb = await viaProxy(`/api/gmail/oauth/callback?code=good-code&state=${encodeURIComponent(state)}`, { headers: { Cookie: `CF_Authorization=user-session; ${jar}` } });
    expect(cb.status).toBe(302);
    const loc = new URL(cb.headers.get('location'));
    expect(loc.origin).toBe(new URL(env.CLIENT_ORIGIN).origin);
    expect(loc.pathname).toBe('/settings');
    expect(loc.searchParams.get('gmail')).toBe('connected');
    expect(cb.headers.get('set-cookie')).toBe(null); // the session is kept as it was

    const status = await (await viaProxy('/api/gmail/status')).json();
    expect(status).toMatchObject({ connected: true, account_email: 'me@gmail.com' });
    expect(JSON.stringify(status)).not.toContain('rt-secret');
    expect(edgeCalls.every((c) => c.hadToken)).toBe(true);
    expect(google.sent).toBe(0); // connecting never sends email
  });

  it('a reused or forged state redirects back with an error, and nothing is connected', async () => {
    const cb = await viaProxy('/api/gmail/oauth/callback?code=good-code&state=forged-state');
    expect(cb.status).toBe(302);
    const loc = new URL(cb.headers.get('location'));
    expect(loc.pathname).toBe('/settings');
    expect(loc.searchParams.get('gmail')).toBe('error');
    expect((await (await viaProxy('/api/gmail/status')).json()).connected).toBe(false);
  });

  it('the API refuses requests that bypass the proxy credentials', async () => {
    const r = await proxyRequest(new Request(`${PAGES}/api/profile`), { ...ENV, CF_ACCESS_CLIENT_SECRET: 'wrong' }, edge);
    expect(r.status).toBe(502);
    // and directly, without an Access JWT, the API itself says no
    const direct = await fetch(`http://127.0.0.1:${port}/api/profile`);
    expect(direct.status).toBe(401);
  });
});
