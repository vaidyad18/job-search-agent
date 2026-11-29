import { AppError } from '../utils/errors.js';

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'job-agent';

/** Rejects requests whose Host header isn't local (DNS-rebinding protection). */
export function hostGuard(req, _res, next) {
  const host = (req.headers.host || '').toLowerCase();
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  if (!LOCAL_HOSTNAMES.has(hostname)) return next(new AppError(403, 'Host not allowed', { code: 'HOST_NOT_ALLOWED' }));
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
