/**
 * Cloudflare Pages Function: same-origin proxy for /api/* to the backend behind Cloudflare Tunnel.
 *
 * Browser ──(Access: your login)──► Pages /api/* ──(this function + proxy credential)──► tunnel URL ──► cloudflared ──► Express
 *
 * Configuration comes ONLY from Pages environment variables / secrets — never from the request:
 *   API_ORIGIN               https://<random>.trycloudflare.com (Quick Tunnel) or https://api.example.com (named tunnel)
 *   CF_ACCESS_TEAM_DOMAIN    myteam.cloudflareaccess.com
 *   CF_ACCESS_AUD            AUD tag of the Access application that protects THIS site (64 hex; comma-separate several)
 * and at least one upstream credential:
 *   PROXY_SHARED_SECRET      (secret) Quick Tunnel: sent as X-Proxy-Auth; the same value is in the laptop's .env
 *   CF_ACCESS_CLIENT_ID +    (secrets) named tunnel behind Access: a service token for the API's Access application
 *   CF_ACCESS_CLIENT_SECRET
 * Missing or malformed configuration fails closed (503); nothing is forwarded. The credentials are only ever sent
 * upstream — never to the browser.
 *
 * 1. The visitor must carry a valid Access login token for this site (Cf-Access-Jwt-Assertion header, or the
 *    CF_Authorization cookie): RS256 signature with a key from https://<team>/cdn-cgi/access/certs only, issuer, audience,
 *    exp (required), nbf and iat. This holds even on a hostname someone forgot to put behind Access (e.g. *.pages.dev).
 * 2. Request headers are forwarded from an allowlist only: cookies, any client-sent Cf-Access-* credentials or JWT,
 *    Host and X-Forwarded-* never reach the API. The service-token credentials are added after that filtering.
 * 3. Responses: redirects are passed through unfollowed (Gmail OAuth relies on the backend's Location); a Location on the
 *    API origin is rewritten to this site; a redirect to Access login, or an HTML 401/403 from Access, means the service
 *    token was rejected → 502. Set-Cookie from upstream is dropped (the API sets none; cookies Access may set for the API
 *    hostname must not reach the browser).
 */

const FORWARD_REQUEST_HEADERS = ['accept', 'accept-language', 'content-type', 'x-requested-with', 'user-agent', 'if-none-match', 'if-modified-since', 'range'];
const DROP_RESPONSE_HEADERS = ['x-proxy-auth', 'cf-access-client-id', 'cf-access-client-secret', 'set-cookie', 'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length'];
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
  if (!origin || !TEAM_DOMAIN_RE.test(teamDomain) || !audiences.length || !audiences.every((a) => AUD_RE.test(a))) return null;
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
  return { apiOrigin: u.origin, clientId: clientId || null, clientSecret: clientSecret || null, proxySecret: proxySecret || null, teamDomain, audiences };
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
export async function verifyVisitor(request, config, deps) {
  const token = request.headers.get('cf-access-jwt-assertion') || cookie(request.headers.get('cookie'), 'CF_Authorization');
  if (!token || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => B64URL_RE.test(p))) return null;
  const header = b64json(parts[0]);
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return null;
  let key = (await loadKeys(config.teamDomain, false, deps)).get(header.kid);
  if (!key) key = (await loadKeys(config.teamDomain, true, deps)).get(header.kid);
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
  if (c.iss !== `https://${config.teamDomain}`) return null;
  if (!aud.some((a) => typeof a === 'string' && config.audiences.includes(a))) return null;
  if (typeof c.exp !== 'number' || nowSec > c.exp + CLOCK_SKEW_SEC) return null;
  if (c.nbf !== undefined && (typeof c.nbf !== 'number' || c.nbf > nowSec + CLOCK_SKEW_SEC)) return null;
  if (c.iat !== undefined && (typeof c.iat !== 'number' || c.iat > nowSec + CLOCK_SKEW_SEC)) return null;
  return c;
}

// ---- Proxy ----

export async function proxyRequest(request, env, { fetch: fetchImpl = (...a) => fetch(...a), certsFetch = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  const config = readConfig(env);
  if (!config) return jsonError(503, 'PROXY_NOT_CONFIGURED', 'The API proxy is not configured');

  const incoming = new URL(request.url);
  if (incoming.pathname !== '/api' && !incoming.pathname.startsWith('/api/')) return jsonError(404, 'NOT_FOUND', 'Not found');
  if (new URL(config.apiOrigin).host === incoming.host) return jsonError(503, 'PROXY_NOT_CONFIGURED', 'API_ORIGIN must not point at this site');

  if (!(await verifyVisitor(request, config, { certsFetch, now }))) return jsonError(401, 'ACCESS_REQUIRED', 'Sign in through Cloudflare Access to use this site');

  // Fixed origin from configuration; only the path and query come from the request.
  const target = new URL(incoming.pathname + incoming.search, config.apiOrigin);

  const headers = new Headers();
  for (const name of FORWARD_REQUEST_HEADERS) {
    const v = request.headers.get(name);
    if (v !== null) headers.set(name, v);
  }
  // Added after filtering, so nothing the client sent can replace them.
  if (config.proxySecret) headers.set('X-Proxy-Auth', config.proxySecret);
  if (config.clientId) {
    headers.set('CF-Access-Client-Id', config.clientId);
    headers.set('CF-Access-Client-Secret', config.clientSecret);
  }

  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    if (Number(request.headers.get('content-length') || 0) > MAX_BODY_BYTES) return jsonError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    body = await request.arrayBuffer();
    if (body.byteLength > MAX_BODY_BYTES) return jsonError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
  }

  let upstream;
  try {
    upstream = await fetchImpl(target.toString(), { method: request.method, headers, body, redirect: 'manual' });
  } catch {
    return jsonError(502, 'API_UNREACHABLE', 'The API is not reachable right now (is the laptop and tunnel running?)');
  }

  const out = new Headers(upstream.headers);
  for (const name of DROP_RESPONSE_HEADERS) out.delete(name);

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
