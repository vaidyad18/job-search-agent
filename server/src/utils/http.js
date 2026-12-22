import robotsParser from 'robots-parser';
import { AppError } from './errors.js';
import { env } from '../config/env.js';
import { __setNetGuardDoubles, isLocalhostName, pinnedRequest, resolvePublicAddress } from './netGuard.js';

export { resolvePublicAddress };

export const USER_AGENT = 'JobOutreachAgent/0.1 (personal job-search assistant; respects robots.txt)';
const MAX_BYTES = 3 * 1024 * 1024;

// Transport. Production: pinnedFetch (connects to the address that was resolved and checked; see netGuard.js).
// Tests may replace it with a fetch-like double; DNS answers, sockets and an extra CA are doubled in netGuard.
let fetchOverride = null;
export function __setHttpTestDoubles({ fetch: f, resolve, connect, ca } = {}) {
  if (f !== undefined) fetchOverride = f;
  __setNetGuardDoubles({ resolve, connect, ca });
  robotsCache.clear();
}

const privateUrl = () => new AppError(400, 'URLs pointing to local or private networks are not allowed', { code: 'INVALID_URL' });

/** Parse and check an http(s) URL without DNS (the request itself resolves the host once, see guardedFetch). */
function parseHttpUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError(400, 'Invalid URL', { code: 'INVALID_URL' });
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AppError(400, 'Only http(s) URLs are supported', { code: 'INVALID_URL' });
  if (isLocalhostName(url.hostname)) throw privateUrl();
  return url;
}

/**
 * Only public http(s) URLs — prevents the app being used to probe the local network (SSRF). A CHECK only: it does
 * not reserve the address, so code that then connects must connect through netGuard (pinnedRequest / egress proxy).
 */
export async function assertPublicUrl(raw) {
  const url = parseHttpUrl(raw);
  await resolvePublicAddress(url.hostname);
  return url;
}

/** One request to an already-checked address, wrapped as a WHATWG Response for the callers below. */
async function pinnedFetch(url, opts, address) {
  let r;
  try {
    r = await pinnedRequest(url, { address, method: opts.method || 'GET', headers: opts.headers, body: opts.body, signal: opts.signal, maxBytes: opts.maxBytes || MAX_BYTES });
  } catch (err) {
    if (err.reason === 'too_large') throw new AppError(422, 'Page is too large to process', { code: 'FETCH_FAILED' });
    throw err;
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(r.headers)) {
    if (['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) continue; // body already decoded
    for (const one of [].concat(v)) headers.append(k, one);
  }
  const noBody = [101, 204, 205, 304].includes(r.status) || r.status < 200;
  return new Response(noBody ? null : r.body, { status: r.status < 200 ? 502 : r.status, headers });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
// Headers kept when a redirect changes origin. Everything else (Authorization, Cookie, and API keys sent in custom
// headers such as X-API-KEY) stays with the origin it was meant for.
const CROSS_ORIGIN_SAFE_HEADERS = new Set(['user-agent', 'accept', 'accept-language', 'content-type']);
const defaultPort = (u) => u.port || (u.protocol === 'https:' ? '443' : '80');

/**
 * The static fetch path. For every hop (the first request and each redirect):
 *  - the hostname is resolved ONCE and every answer must be public (netGuard.resolvePublicAddress);
 *  - the request connects to exactly that checked address (pinnedFetch), with the original hostname for Host/SNI/TLS;
 *  - redirects are never followed by the runtime: a target is validated (http(s), no user:pass@, port 80/443 unless
 *    same host and port, resolved + checked) BEFORE anything is sent to it, then requested pinned to its own address.
 * When the origin changes only CROSS_ORIGIN_SAFE_HEADERS are kept, so credentials and API keys are never sent to
 * another origin; 303 (and 301/302 after POST) continue as a body-less GET.
 * `address`: the first hop's already-checked address (fetchPage resolves before robots.txt); otherwise resolved here.
 * `onHop(url)` runs before each redirect target is requested (fetchPage checks robots.txt there).
 * Resolves { res, url } with the final response and its URL.
 */
async function guardedFetch(startUrl, init = {}, { maxRedirects = MAX_REDIRECTS, onHop, address } = {}) {
  let url = startUrl;
  let opts = { ...init, headers: { ...(init.headers || {}) }, redirect: 'manual' };
  let pinned = address ?? (await resolvePublicAddress(url.hostname));
  for (let hop = 0; ; hop++) {
    const res = fetchOverride ? await fetchOverride(url.href, opts) : await pinnedFetch(url, opts, pinned);
    const location = res.headers?.get?.('location');
    if (!REDIRECT_STATUSES.has(res.status) || !location) return { res, url };
    await res.body?.cancel?.().catch(() => {});
    if (hop >= maxRedirects) throw new AppError(422, `Too many redirects (more than ${maxRedirects})`, { code: 'FETCH_FAILED' });
    let next;
    try {
      next = new URL(location, url);
    } catch {
      throw new AppError(422, 'The page redirected to an invalid address', { code: 'FETCH_FAILED' });
    }
    if (!['http:', 'https:'].includes(next.protocol)) throw new AppError(400, `Redirect to a ${next.protocol} URL is not allowed`, { code: 'INVALID_URL' });
    if (next.username || next.password) throw new AppError(400, 'Redirect to a URL with credentials is not allowed', { code: 'INVALID_URL' });
    const sameHostPort = next.hostname === url.hostname && defaultPort(next) === defaultPort(url);
    if (!['80', '443'].includes(defaultPort(next)) && !sameHostPort) throw new AppError(400, `Redirect to port ${next.port} is not allowed`, { code: 'INVALID_URL' });
    pinned = await resolvePublicAddress(next.hostname); // the redirect target's own lookup; private → INVALID_URL, before any request
    if (onHop) await onHop(next);
    if (next.origin !== url.origin) {
      const headers = {};
      for (const [k, v] of Object.entries(opts.headers)) if (CROSS_ORIGIN_SAFE_HEADERS.has(k.toLowerCase())) headers[k] = v;
      opts = { ...opts, headers };
    }
    if (res.status === 303 || ([301, 302].includes(res.status) && opts.method && opts.method.toUpperCase() !== 'GET' && opts.method.toUpperCase() !== 'HEAD')) {
      const headers = { ...opts.headers };
      for (const k of Object.keys(headers)) if (k.toLowerCase() === 'content-type') delete headers[k];
      opts = { ...opts, method: 'GET', body: undefined, headers };
    }
    url = next;
  }
}

const robotsCache = new Map();
async function robotsAllows(url) {
  const origin = url.origin;
  if (!robotsCache.has(origin)) {
    const robotsUrl = `${origin}/robots.txt`;
    let body = '';
    try {
      const { res } = await guardedFetch(new URL(robotsUrl), { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
      if (res.ok) body = (await res.text()).slice(0, 500_000);
      // 4xx => no robots.txt => allowed. 5xx => treat as disallow (per RFC 9309).
      else if (res.status >= 500) body = 'User-agent: *\nDisallow: /';
    } catch {
      body = '';
    }
    robotsCache.set(origin, robotsParser(robotsUrl, body));
  }
  return robotsCache.get(origin).isAllowed(url.href, USER_AGENT) !== false;
}

async function readLimited(res, maxBytes = MAX_BYTES) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len > maxBytes) throw new AppError(422, 'Page is too large to process', { code: 'FETCH_FAILED' });
  const text = await res.text();
  return text.length > maxBytes ? text.slice(0, maxBytes) : text;
}

/** Fetch a public web page, honouring robots.txt. Returns { url, status, contentType, body }. */
export async function fetchPage(raw, { checkRobots = true, timeoutMs = 15000 } = {}) {
  const url = parseHttpUrl(raw);
  const address = await resolvePublicAddress(url.hostname); // the page request's single lookup (robots.txt has its own)
  if (checkRobots && !(await robotsAllows(url))) {
    throw new AppError(422, `${url.hostname} does not allow automated access to this page (robots.txt). Paste the job description instead.`, { code: 'ROBOTS_DISALLOWED' });
  }
  let res;
  let finalUrl;
  try {
    ({ res, url: finalUrl } = await guardedFetch(
      url,
      { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5' }, signal: AbortSignal.timeout(timeoutMs) },
      {
        address,
        // A redirect to another origin must also be allowed by that origin's robots.txt.
        onHop: async (next) => {
          if (checkRobots && next.origin !== url.origin && !(await robotsAllows(next))) {
            throw new AppError(422, `${next.hostname} does not allow automated access to this page (robots.txt). Paste the job description instead.`, { code: 'ROBOTS_DISALLOWED' });
          }
        },
      }
    ));
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(422, `Could not fetch the page: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { code: 'FETCH_FAILED' });
  }
  if ([401, 403, 429].includes(res.status)) {
    throw new AppError(422, `The site refused automated access (HTTP ${res.status}). Paste the job description instead.`, { code: 'ACCESS_RESTRICTED' });
  }
  if (!res.ok) throw new AppError(422, `The page returned HTTP ${res.status}`, { code: 'FETCH_FAILED' });
  return { url: finalUrl.href, status: res.status, contentType: res.headers.get('content-type') || '', body: await readLimited(res) };
}

/**
 * GET a public JSON API (official endpoints such as ATS job-board APIs). Returns null on 404.
 * `allowedHosts`: if given, the URL and every redirect target must be one of these exact hostnames (fixed platform
 * API hosts), checked before anything is sent there. `maxBytes`: response size limit (default 3 MB). `signal`: abort
 * the request early (e.g. a background task's timeout), in addition to `timeoutMs`.
 */
export async function fetchJson(raw, { timeoutMs = 15000, headers = {}, allowedHosts, maxBytes = MAX_BYTES, signal } = {}) {
  const url = parseHttpUrl(raw);
  const hostAllowed = (u) => !allowedHosts || allowedHosts.includes(u.hostname.toLowerCase());
  if (!hostAllowed(url) || (allowedHosts && url.protocol !== 'https:')) throw new AppError(400, `Requests to ${url.hostname} are not allowed here`, { code: 'INVALID_URL' });
  let res;
  try {
    ({ res } = await guardedFetch(
      url,
      { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers }, signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs), maxBytes },
      {
        onHop: async (next) => {
          if (!hostAllowed(next) || (allowedHosts && next.protocol !== 'https:')) throw new AppError(400, `Redirect to ${next.hostname} is not allowed`, { code: 'INVALID_URL' });
        },
      }
    ));
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(422, `Could not reach ${url.hostname}: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { code: 'FETCH_FAILED' });
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new AppError(422, `${url.hostname} returned HTTP ${res.status}`, { code: 'FETCH_FAILED', details: { status: res.status } });
  const text = await readLimited(res, maxBytes);
  try {
    return JSON.parse(text);
  } catch {
    // An upstream failure, not a problem with the client's request: 502 Bad Gateway.
    throw new AppError(502, `${url.hostname} returned a response that is not valid JSON`, { code: 'FETCH_FAILED' });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, env.isTest ? 0 : ms));

/**
 * JSON request to a public API with timeout and one retry on 429/5xx/network errors.
 * Throws AppError with details.status. Secrets belong in headers, never in error messages.
 */
export async function requestJson(raw, { method = 'GET', headers = {}, body, timeoutMs = 12000, retries = 1 } = {}) {
  const url = parseHttpUrl(raw);
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      ({ res } = await guardedFetch(url, {
        method,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      }));
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (attempt < retries) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      // details.timeout: the request may have reached the provider (metered calls then count it as charged).
      throw new AppError(502, `Could not reach ${url.hostname}: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { code: 'UPSTREAM_UNAVAILABLE', details: { timeout: err.name === 'TimeoutError' } });
    }
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      await sleep(Math.min(5000, Number(res.headers.get('retry-after')) * 1000 || 1200 * (attempt + 1)));
      continue;
    }
    if (res.status === 404) return null;
    const text = await readLimited(res);
    if (!res.ok) throw new AppError(res.status === 429 ? 429 : 502, `${url.hostname} returned HTTP ${res.status}`, { code: res.status === 429 ? 'UPSTREAM_RATE_LIMITED' : 'UPSTREAM_ERROR', details: { status: res.status } });
    try {
      return JSON.parse(text);
    } catch {
      throw new AppError(502, `${url.hostname} returned invalid JSON`, { code: 'UPSTREAM_ERROR' });
    }
  }
}
