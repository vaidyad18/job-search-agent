/**
 * Vercel Function (R1.3, R1.4): the same-origin /api/* proxy for the Vercel-hosted frontend, in front of the backend on
 * AWS EC2 (Caddy terminating HTTPS, then the API container).
 *
 * Browser ──► https://<project>.vercel.app ──/api/*──► this function ──HTTPS + X-Proxy-Auth──► https://<elastic-ip> (Caddy)
 *
 * It runs the tested Cloudflare Pages proxy (functions/api/[[path]].js) unchanged: same header allowlist, session cookie
 * only, X-Proxy-Auth added here and never sent to the browser, Origin check on writes, redirect rewriting, Set-Cookie
 * filtering. Only the platform details differ (see vercelPlatform below).
 *
 * vercel.json rewrites /api/<path> to /api/proxy?__path=<path>; the original path is rebuilt here, and the request is
 * refused unless it stays under /api/. Configuration: Vercel environment variables API_ORIGIN and PROXY_SHARED_SECRET
 * (server-side only; never prefixed VITE_, so never in the browser bundle).
 */
import { proxyRequest } from '../functions/api/[[path]].js';

// Vercel rejects request bodies over 4.5 MB before the function runs; the cap here matches it.
export const VERCEL_MAX_BODY_BYTES = 4.5 * 1024 * 1024;
const IP_RE = /^[0-9A-Fa-f:.]{2,45}$/;

export const vercelPlatform = {
  // x-real-ip is set by Vercel's edge to the visitor's address (not taken from the browser).
  clientIp: (request) => {
    const ip = request.headers.get('x-real-ip');
    return ip && IP_RE.test(ip) ? ip : null;
  },
  maxBodyBytes: VERCEL_MAX_BODY_BYTES,
  timeoutMs: 55_000, // below the function's maxDuration (60 s in vercel.json)
  // While the API container restarts (deploy, crash, reboot) Caddy answers 502: a GET is retried once, writes never.
  unavailableRetry: { retryMs: 2_000 },
  unreachableMessage: 'The API is not reachable right now. Try again shortly.',
};

/** Restore /api/<path>?<query> from the rewrite, dropping the internal __path parameter. */
export function originalRequest(request) {
  const url = new URL(request.url);
  const rewritten = url.searchParams.get('__path');
  url.searchParams.delete('__path');
  if (url.pathname === '/api/proxy' && rewritten !== null) {
    url.pathname = `/api/${rewritten.replace(/^\/+/, '')}`;
  }
  // Normalised by URL(): a path that tries to leave /api/ is caught by proxyRequest's /api check.
  const normalised = new URL(url.pathname + url.search, url.origin);
  const init = { method: request.method, headers: request.headers };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
    init.duplex = 'half';
  }
  return new Request(normalised, init);
}

export async function handle(request, deps = {}) {
  return proxyRequest(originalRequest(request), deps.env ?? process.env, { ...deps, platform: { ...vercelPlatform, ...deps.platform } });
}

export const GET = (request) => handle(request);
export const HEAD = GET;
export const POST = GET;
export const PUT = GET;
export const PATCH = GET;
export const DELETE = GET;
export const OPTIONS = GET;
