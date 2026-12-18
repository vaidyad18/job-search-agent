import crypto from 'node:crypto';
import net from 'node:net';
import { AppError } from '../utils/errors.js';
import { logger } from '../config/logger.js';
import { PROXY_AUTH_HEADER, PROXY_CLIENT_IP_HEADER } from '../config/deployment.js';

/**
 * Quick Tunnel mode: every request must carry the shared secret that only the Pages Function knows (X-Proxy-Auth).
 * The comparison is constant-time over SHA-256 digests (no length or prefix timing leak). The secret is never logged or
 * echoed; callers get a generic error. A request straight to the trycloudflare.com URL without it gets 401.
 */
const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();

export function proxyAuthGuard(secret) {
  if (typeof secret !== 'string' || secret.length < 43) throw new Error('A strong proxy secret is required');
  const expected = digest(secret);
  return (req, _res, next) => {
    const got = req.headers[PROXY_AUTH_HEADER];
    const clientIp = req.headers[PROXY_CLIENT_IP_HEADER];
    delete req.headers[PROXY_CLIENT_IP_HEADER];
    if (typeof got !== 'string' || !got) {
      return next(new AppError(401, 'Authentication required', { code: 'PROXY_AUTH_REQUIRED' }));
    }
    if (got.length > 512 || !crypto.timingSafeEqual(digest(got), expected)) {
      logger.warn({ path: req.path }, 'Proxy credential rejected');
      return next(new AppError(401, 'Authentication failed', { code: 'PROXY_AUTH_DENIED' }));
    }
    // Don't let the credential travel any further inside the app.
    delete req.headers[PROXY_AUTH_HEADER];
    // The visitor's IP as seen by the Pages Function (from Cloudflare's CF-Connecting-IP). Trusted only on a request that
    // carried the secret, and used only to key the sign-in rate limit.
    if (typeof clientIp === 'string' && net.isIP(clientIp)) req.proxyClientIp = clientIp;
    next();
  };
}
