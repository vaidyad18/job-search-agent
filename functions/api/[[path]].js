/**
 * Cloudflare Pages Function: same-origin proxy for /api/* to the backend behind a Cloudflare Tunnel.
 *
 * Browser ──► Pages (login screen) ──/api/*──► this function ──(X-Proxy-Auth)──► tunnel URL ──► cloudflared ──► Express
 *
 * Who may use the app is decided by the backend: a password sign-in with an HttpOnly session cookie (see
 * server/src/middleware/sessionAuth.js). This function makes sure that only this site can talk to the backend, and that
 * nothing the browser sends can impersonate it.
 *
 * Configuration comes ONLY from Pages environment variables / secrets — never from the request:
 *   API_ORIGIN               https://<random>.trycloudflare.com (Quick Tunnel) or https://api.example.com (named tunnel)
 * and at least one upstream credential:
 *   PROXY_SHARED_SECRET      (secret) sent as X-Proxy-Auth; the same value is in the laptop's .env
 *   CF_ACCESS_CLIENT_ID +    (secrets) optional, future named tunnel behind Access: a service token
 *   CF_ACCESS_CLIENT_SECRET
 * Optional extra visitor check, only if you later use Cloudflare Access (not needed for the free setup):
 *   CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD — then a valid Access login token is required as well.
 * Missing or malformed configuration fails closed (503); nothing is forwarded. Credentials are only ever sent upstream.
 *
 * Requests: /api paths only; the target origin is fixed; bodies are capped. Headers are forwarded from an allowlist; the
 * Cookie header is rebuilt with the app's session cookie ONLY (no other cookie, no Authorization, no client-sent
 * X-Proxy-Auth / Cf-Access-* / X-Forwarded-*). State-changing requests must come from this site (Origin check).
 * Responses: redirects are passed through unfollowed (Gmail OAuth); a Location on the API origin is rewritten to this
 * site; Set-Cookie is passed through ONLY for the session cookie and only without a Domain attribute.
 */

const FORWARD_REQUEST_HEADERS = ['accept', 'accept-language', 'content-type', 'x-requested-with', 'x-csrf-token', 'origin', 'user-agent', 'if-none-match', 'if-modified-since', 'range'];
export const SESSION_COOKIE = '__Host-jsa_session';
const SESSION_VALUE_RE = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
const IP_RE = /^[0-9A-Fa-f:.]{2,45}$/;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DROP_RESPONSE_HEADERS = ['x-proxy-auth', 'x-proxy-client-ip', 'cf-access-client-id', 'cf-access-client-secret', 'set-cookie', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length'];
const MAX_BODY_BYTES = 6 * 1024 * 1024; // resume upload limit is 5 MB, JSON 1 MB
const TEAM_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
const AUD_RE = /^[0-9a-f]{64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const SECRET_RE = /^[A-Za-z0-9_-]{43,256}$/; // ≥ 32 random bytes, base64url or hex (same rule as the server)
const CLOCK_SKEW_SEC = 60;
const KEY_TTL_MS = 10 * 60_000;
const MIN_REFRESH_MS = 30_000;

const jsonError = (status, code, message) =>
  new Response(JSON.stringify({ error: { code, message } }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** Validate the deployment configuration; returns null when unusable. */
export function readConfig(env) {
  const origin = str(env?.API_ORIGIN);
  const clientId = str(env?.CF_ACCESS_CLIENT_ID);
  const clientSecret = str(env?.CF_ACCESS_CLIENT_SECRET);
  const proxySecret = str(env?.PROXY_SHARED_SECRET);
  const teamDomain = str(env?.CF_ACCESS_TEAM_DOMAIN).toLowerCase();
  const audiences = str(env?.CF_ACCESS_AUD)
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!origin) return null;
  // Optional Access visitor check: both or neither, and well-formed.
  if (!!teamDomain !== !!audiences.length) return null;
  if (teamDomain && (!TEAM_DOMAIN_RE.test(teamDomain) || !audiences.every((a) => AUD_RE.test(a)))) return null;
  // Upstream credentials: the shared secret and/or a complete service token; at least one, nothing half-set or weak.
  if (!!clientId !== !!clientSecret) return null;
  if (proxySecret && (!SECRET_RE.test(proxySecret) || new Set(proxySecret).size < 12)) return null;
  if (!proxySecret && !clientId) return null;
  let u;
  try {
    u = new URL(origin);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null;
  return { apiOrigin: u.origin, clientId: clientId || null, clientSecret: clientSecret || null, proxySecret: proxySecret || null, access: teamDomain ? { teamDomain, audiences } : null };
}

// ---- Access login token verification (WebCrypto) ----

const keyCache = new Map(); // teamDomain → { keys: Map(kid → CryptoKey), fetchedAt, lastAttemptAt }
export const __resetKeyCache = () => keyCache.clear();

const b64urlBytes = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const b64json = (s) => {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

async function loadKeys(teamDomain, force, { certsFetch, now }) {
  const entry = keyCache.get(teamDomain) || { keys: new Map(), fetchedAt: 0, lastAttemptAt: -Infinity };
  keyCache.set(teamDomain, entry);
  const t = now();
  if (!force && entry.keys.size && t - entry.fetchedAt < KEY_TTL_MS) return entry.keys;
  if (t - entry.lastAttemptAt < MIN_REFRESH_MS) return entry.keys;
  entry.lastAttemptAt = t;
  try {
    const res = await certsFetch(`https://${teamDomain}/cdn-cgi/access/certs`, { redirect: 'error', headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const next = new Map();
    for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
      if (jwk?.kty !== 'RSA' || typeof jwk.kid !== 'string' || !jwk.kid || (jwk.alg && jwk.alg !== 'RS256') || (jwk.use && jwk.use !== 'sig')) continue;
      try {
        next.set(jwk.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
      } catch {
        /* skip unusable key */
      }
    }
    if (next.size) {
      entry.keys = next;
      entry.fetchedAt = now();
    }
  } catch {
    /* keep the last good keys */
  }
  return entry.keys;
}

const cookie = (header, name) => {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
};

/** Returns the verified claims, or null. */
export async function verifyVisitor(request, access, deps) {
  const token = request.headers.get('cf-access-jwt-assertion') || cookie(request.headers.get('cookie'), 'CF_Authorization');
  if (!token || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => B64URL_RE.test(p))) return null;
  const header = b64json(parts[0]);
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return null;
  let key = (await loadKeys(access.teamDomain, false, deps)).get(header.kid);
  if (!key) key = (await loadKeys(access.teamDomain, true, deps)).get(header.kid);
  if (!key) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch {
    ok = false;
  }
  if (!ok) return null;
  const c = b64json(parts[1]);
  if (!c) return null;
  const nowSec = deps.now() / 1000;
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (c.iss !== `https://${access.teamDomain}`) return null;
  if (!aud.some((a) => typeof a === 'string' && access.audiences.includes(a))) return null;
  if (typeof c.exp !== 'number' || nowSec > c.exp + CLOCK_SKEW_SEC) return null;
  if (c.nbf !== undefined && (typeof c.nbf !== 'number' || c.nbf > nowSec + CLOCK_SKEW_SEC)) return null;
  if (c.iat !== undefined && (typeof c.iat !== 'number' || c.iat > nowSec + CLOCK_SKEW_SEC)) return null;
  return c;
}

// ---- Proxy ----

function upstreamSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const v = headers.get('set-cookie');
  return v ? [v] : [];
}

/**
 * Platform options (R1.3; the defaults are the Cloudflare Pages behaviour, unchanged):
 *   clientIp(request)  the visitor's IP as set by the platform's edge (Pages: CF-Connecting-IP; Vercel: x-real-ip)
 *   maxBodyBytes       request body cap (Vercel's platform limit is 4.5 MB)
 *   timeoutMs          give up on the API after this long: 504 API_TIMEOUT, never retried
 *   unavailableRetry   { retryMs } for a backend behind its own reverse proxy (R1.4: Caddy on EC2): while the app is
 *                      restarting, the reverse proxy answers a non-JSON 502/503/504. Such an answer, or no answer, becomes
 *                      503 API_UNAVAILABLE, and a GET/HEAD is retried once after retryMs. Writes are never retried.
 *   unreachableMessage text of the 502 when the API can't be reached
 */
export const DEFAULT_PLATFORM = {
  clientIp: (request) => request.headers.get('cf-connecting-ip'),
  maxBodyBytes: MAX_BODY_BYTES,
  timeoutMs: null,
  unavailableRetry: null,
  unreachableMessage: 'The API is not reachable right now (is the laptop and tunnel running?)',
};
const EDGE_ERROR_STATUSES = new Set([502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function proxyRequest(request, env, { fetch: fetchImpl = (...a) => fetch(...a), certsFetch = (...a) => fetch(...a), now = () => Date.now(), platform = {} } = {}) {
  const opts = { ...DEFAULT_PLATFORM, ...platform };
  const config = readConfig(env);
  if (!config) return jsonError(503, 'PROXY_NOT_CONFIGURED', 'The API proxy is not configured');

  const incoming = new URL(request.url);
  if (incoming.pathname !== '/api' && !incoming.pathname.startsWith('/api/')) return jsonError(404, 'NOT_FOUND', 'Not found');
  if (new URL(config.apiOrigin).host === incoming.host) return jsonError(503, 'PROXY_NOT_CONFIGURED', 'API_ORIGIN must not point at this site');

  if (config.access && !(await verifyVisitor(request, config.access, { certsFetch, now }))) return jsonError(401, 'ACCESS_REQUIRED', 'Sign in through Cloudflare Access to use this site');

  // Cross-site requests can't change anything: state-changing methods must come from this site. (The backend checks the
  // Origin, the X-Requested-With header and the session's CSRF token as well.)
  if (!SAFE_METHODS.has(request.method) && request.headers.get('origin') !== incoming.origin) {
    return jsonError(403, 'CSRF_REJECTED', 'Request origin not allowed');
  }

  // Fixed origin from configuration; only the path and query come from the request.
  const target = new URL(incoming.pathname + incoming.search, config.apiOrigin);

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const v = request.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  // Only the app's session cookie travels upstream; every other browser cookie stays here.
  const session = cookie(request.headers.get('cookie'), SESSION_COOKIE);
  if (session && SESSION_VALUE_RE.test(session)) headers.set('cookie', `${SESSION_COOKIE}=${session}`);
  // Added after filtering, so nothing the client sent can replace them. CF-Connecting-IP is set by Cloudflare's edge
  // (not the browser); the backend uses it only to key the sign-in rate limit, and only with a valid X-Proxy-Auth.
  const ip = opts.clientIp(request);
  if (config.proxySecret && ip && IP_RE.test(ip)) headers.set('X-Proxy-Client-IP', ip);
  if (config.proxySecret) headers.set('X-Proxy-Auth', config.proxySecret);
  if (config.clientId) {
    headers.set('CF-Access-Client-Id', config.clientId);
    headers.set('CF-Access-Client-Secret', config.clientSecret);
  }

  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    if (Number(request.headers.get('content-length') || 0) > opts.maxBodyBytes) return jsonError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    body = await request.arrayBuffer();
    if (body.byteLength > opts.maxBodyBytes) return jsonError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
  }

  const send = () => fetchImpl(target.toString(), { method: request.method, headers, body, redirect: 'manual', ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}) });
  // The app itself always answers errors with JSON; a 502/503/504 that isn't JSON comes from the platform's edge.
  const edgeError = (res) => EDGE_ERROR_STATUSES.has(res.status) && !(res.headers.get('content-type') || '').includes('application/json');
  const canRetry = opts.unavailableRetry && SAFE_METHODS.has(request.method);
  let upstream;
  for (let attempt = 1; ; attempt++) {
    try {
      upstream = await send();
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        return jsonError(504, 'API_TIMEOUT', 'The API took too long to answer. Nothing was retried: check whether the action happened before trying again.');
      }
      upstream = null;
    }
    const failed = !upstream || (opts.unavailableRetry && edgeError(upstream));
    if (!failed) break;
    if (canRetry && attempt === 1) {
      await upstream?.body?.cancel?.().catch(() => {});
      await sleep(opts.unavailableRetry.retryMs);
      continue;
    }
    if (opts.unavailableRetry) return jsonError(503, 'API_UNAVAILABLE', 'The API is not responding right now (it may be restarting). Try again in a minute.');
    return jsonError(502, 'API_UNREACHABLE', opts.unreachableMessage);
  }

  const out = new Headers(upstream.headers);
  for (const name of DROP_RESPONSE_HEADERS) out.delete(name);
  // Session cookie only, host-only (no Domain), so it stays scoped to this Pages hostname.
  for (const c of upstreamSetCookies(upstream.headers)) {
    const name = c.slice(0, c.indexOf('=')).trim();
    if (name === SESSION_COOKIE && !/;\s*domain\s*=/i.test(c)) out.append('set-cookie', c);
  }

  const location = upstream.headers.get('location');
  if (location && upstream.status >= 300 && upstream.status < 400) {
    let loc;
    try {
      loc = new URL(location, target);
    } catch {
      return jsonError(502, 'BAD_UPSTREAM_REDIRECT', 'The API returned an invalid redirect');
    }
    if (loc.hostname === 'cloudflareaccess.com' || loc.hostname.endsWith('.cloudflareaccess.com')) {
      return jsonError(502, 'ACCESS_PROXY_UNAUTHORIZED', 'The API rejected the proxy credentials (check the Access service token)');
    }
    // Never send the browser to the API hostname directly: keep it on this site.
    if (loc.origin === config.apiOrigin) out.set('location', new URL(loc.pathname + loc.search + loc.hash, incoming.origin).toString());
  }

  const type = upstream.headers.get('content-type') || '';
  const code = type.includes('application/json') && (upstream.status === 401 || upstream.status === 403) ? await upstream.clone().json().then((b) => b?.error?.code).catch(() => null) : null;
  if (code === 'PROXY_AUTH_REQUIRED' || code === 'PROXY_AUTH_DENIED') {
    return jsonError(502, 'PROXY_AUTH_REJECTED', 'The API rejected the proxy credential (PROXY_SHARED_SECRET differs between Pages and the laptop)');
  }
  if ((upstream.status === 401 || upstream.status === 403) && !type.includes('application/json')) {
    return jsonError(502, 'ACCESS_PROXY_UNAUTHORIZED', 'The API rejected the proxy credentials (check the Access service token)');
  }

  if (!out.has('cache-control')) out.set('cache-control', 'private, no-store');
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
}

export const onRequest = (context) => proxyRequest(context.request, context.env);
