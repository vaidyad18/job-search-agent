import dns from 'node:dns/promises';
import net from 'node:net';
import robotsParser from 'robots-parser';
import { AppError } from './errors.js';
import { env } from '../config/env.js';

export const USER_AGENT = 'JobOutreachAgent/0.1 (personal job-search assistant; respects robots.txt)';
const MAX_BYTES = 3 * 1024 * 1024;

// Injectable for tests.
let fetchImpl = (...args) => fetch(...args);
let resolveHost = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);
export function __setHttpTestDoubles({ fetch: f, resolve } = {}) {
  if (f) fetchImpl = f;
  if (resolve) resolveHost = resolve;
  robotsCache.clear();
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
}

/** Only public http(s) URLs — prevents the app being used to probe the local network (SSRF). */
export async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError(400, 'Invalid URL', { code: 'INVALID_URL' });
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new AppError(400, 'Only http(s) URLs are supported', { code: 'INVALID_URL' });
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : await resolveHost(host).catch(() => []);
  if (!addrs.length) throw new AppError(422, `Could not resolve host ${url.hostname}`, { code: 'FETCH_FAILED' });
  if (addrs.some(isPrivateIp)) throw new AppError(400, 'URLs pointing to local or private networks are not allowed', { code: 'INVALID_URL' });
  return url;
}

const robotsCache = new Map();
async function robotsAllows(url) {
  const origin = url.origin;
  if (!robotsCache.has(origin)) {
    const robotsUrl = `${origin}/robots.txt`;
    let body = '';
    try {
      const res = await fetchImpl(robotsUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000), redirect: 'follow' });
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

async function readLimited(res) {
  const len = Number(res.headers.get('content-length') || 0);
  if (len > MAX_BYTES) throw new AppError(422, 'Page is too large to process', { code: 'FETCH_FAILED' });
  const text = await res.text();
  return text.length > MAX_BYTES ? text.slice(0, MAX_BYTES) : text;
}

/** Fetch a public web page, honouring robots.txt. Returns { url, status, contentType, body }. */
export async function fetchPage(raw, { checkRobots = true, timeoutMs = 15000 } = {}) {
  const url = await assertPublicUrl(raw);
  if (checkRobots && !(await robotsAllows(url))) {
    throw new AppError(422, `${url.hostname} does not allow automated access to this page (robots.txt). Paste the job description instead.`, { code: 'ROBOTS_DISALLOWED' });
  }
  let res;
  try {
    res = await fetchImpl(url.href, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AppError(422, `Could not fetch the page: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { code: 'FETCH_FAILED' });
  }
  if ([401, 403, 429].includes(res.status)) {
    throw new AppError(422, `The site refused automated access (HTTP ${res.status}). Paste the job description instead.`, { code: 'ACCESS_RESTRICTED' });
  }
  if (!res.ok) throw new AppError(422, `The page returned HTTP ${res.status}`, { code: 'FETCH_FAILED' });
  return { url: res.url || url.href, status: res.status, contentType: res.headers.get('content-type') || '', body: await readLimited(res) };
}

/** GET a public JSON API (official endpoints such as ATS job-board APIs). Returns null on 404. */
export async function fetchJson(raw, { timeoutMs = 15000, headers = {} } = {}) {
  const url = await assertPublicUrl(raw);
  let res;
  try {
    res = await fetchImpl(url.href, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new AppError(422, `Could not reach ${url.hostname}: ${err.message}`, { code: 'FETCH_FAILED' });
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new AppError(422, `${url.hostname} returned HTTP ${res.status}`, { code: 'FETCH_FAILED', details: { status: res.status } });
  return JSON.parse(await readLimited(res));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, env.isTest ? 0 : ms));

/**
 * JSON request to a public API with timeout and one retry on 429/5xx/network errors.
 * Throws AppError with details.status. Secrets belong in headers, never in error messages.
 */
export async function requestJson(raw, { method = 'GET', headers = {}, body, timeoutMs = 12000, retries = 1 } = {}) {
  const url = await assertPublicUrl(raw);
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url.href, {
        method,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (attempt < retries) {
        await sleep(800 * (attempt + 1));
        continue;
      }
      throw new AppError(502, `Could not reach ${url.hostname}: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`, { code: 'UPSTREAM_UNAVAILABLE' });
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
