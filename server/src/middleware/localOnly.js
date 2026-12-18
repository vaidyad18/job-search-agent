import { AppError } from '../utils/errors.js';
import { LOCAL_HOSTNAMES as LOCAL } from '../config/deployment.js';

const LOCAL_HOSTNAMES = new Set(LOCAL);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'job-agent';

/**
 * Rejects requests whose Host header isn't local or an explicitly allowed hostname (DNS-rebinding protection).
 * `allowedHosts` comes from ALLOWED_HOSTS (the tunnel hostname) and is only ever used together with authentication
 * (the proxy secret and/or Cloudflare Access), which app.js enforces.
 */
export function createHostGuard(allowedHosts = []) {
  const allowed = new Set([...LOCAL_HOSTNAMES, ...allowedHosts.map((h) => h.toLowerCase())]);
  return function hostGuard(req, _res, next) {
    const host = (req.headers.host || '').toLowerCase();
    const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
    if (!allowed.has(hostname)) return next(new AppError(403, 'Host not allowed', { code: 'HOST_NOT_ALLOWED' }));
    next();
  };
}

/** Local-only host guard (no extra hosts). */
export const hostGuard = createHostGuard();

/**
 * Without a proxy credential (PROXY_SHARED_SECRET or Cloudflare Access) configured, the API is local-only. A request that came through Cloudflare (e.g. a tunnel
 * that rewrites Host to "localhost") carries Cloudflare's headers — refuse it rather than serve it unauthenticated.
 */
const CLOUDFLARE_HEADERS = ['cf-ray', 'cf-connecting-ip', 'cf-visitor', 'cf-access-jwt-assertion', 'cf-warp-tag-id'];
export function rejectCloudflareTraffic(req, _res, next) {
  if (CLOUDFLARE_HEADERS.some((h) => req.headers[h] !== undefined)) {
    return next(new AppError(403, 'This server is local-only: remote access is not configured', { code: 'ACCESS_NOT_CONFIGURED' }));
  }
  next();
}

/**
 * State-changing requests must carry a custom header. Browsers can't add custom headers
 * cross-origin without a CORS preflight, which our CORS policy rejects — so this blocks CSRF.
 */
export function csrfGuard(req, _res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.headers[CSRF_HEADER] !== CSRF_VALUE) {
    return next(new AppError(403, 'Missing or invalid X-Requested-With header', { code: 'CSRF_REJECTED' }));
  }
  next();
}
