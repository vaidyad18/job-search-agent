import crypto from 'node:crypto';
import { AppError } from '../utils/errors.js';
import { logger } from '../config/logger.js';
import { TEAM_DOMAIN_RE, AUD_RE } from '../config/deployment.js';

/**
 * Cloudflare Access JWT verification (no third-party JWT library; Node's crypto only).
 *
 * Every request that reaches the API through Cloudflare carries `Cf-Access-Jwt-Assertion`, minted by Access after it
 * authenticated the caller (here: the Pages proxy's service token). We check, in order:
 *   - shape and size; header alg === RS256 (no "none", no HMAC → no algorithm-confusion); a key id;
 *   - the RSA signature, with a key from https://<team domain>/cdn-cgi/access/certs ONLY;
 *   - iss === https://<team domain>; aud contains a configured AUD tag; exp (required) not passed;
 *     nbf / iat (when present) not in the future — each with 60 s clock-skew leeway.
 * The cookie form (CF_Authorization) is deliberately NOT accepted: only the header Access itself adds.
 *
 * Key rotation: keys are cached for 10 minutes. A token signed with an unknown key id triggers an immediate refresh
 * (rate-limited to one per 30 s, so forged key ids can't hammer Cloudflare). A failed refresh keeps the last good key
 * set; with no usable keys at all, every request is refused (fail closed).
 */

const MAX_TOKEN_LENGTH = 8192;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

export class AccessTokenError extends Error {
  constructor(reason, { unavailable = false } = {}) {
    super(`Access token rejected: ${reason}`);
    this.reason = reason;
    this.unavailable = unavailable;
  }
}

const b64json = (part, what) => {
  try {
    const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new AccessTokenError(`malformed ${what}`);
  }
};

export function createAccessVerifier({
  teamDomain,
  audiences,
  fetchImpl = (...a) => fetch(...a),
  now = () => Date.now(),
  clockSkewSec = 60,
  cacheTtlMs = 10 * 60_000,
  minRefreshIntervalMs = 30_000,
  fetchTimeoutMs = 5000,
}) {
  if (!TEAM_DOMAIN_RE.test(String(teamDomain))) throw new Error('Invalid Cloudflare Access team domain');
  const auds = [...(audiences || [])];
  if (!auds.length || !auds.every((a) => AUD_RE.test(a))) throw new Error('Invalid Cloudflare Access audience');

  const issuer = `https://${teamDomain}`;
  const certsUrl = `${issuer}/cdn-cgi/access/certs`;
  let keys = new Map(); // kid → KeyObject
  let fetchedAt = 0;
  let lastAttemptAt = -Infinity;
  let inflight = null;

  async function fetchKeys() {
    const res = await fetchImpl(certsUrl, { redirect: 'error', signal: AbortSignal.timeout(fetchTimeoutMs), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`certs endpoint returned HTTP ${res.status}`);
    const body = await res.json();
    const next = new Map();
    for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
      if (jwk?.kty !== 'RSA' || typeof jwk.kid !== 'string' || !jwk.kid) continue;
      if (jwk.alg && jwk.alg !== 'RS256') continue;
      if (jwk.use && jwk.use !== 'sig') continue;
      try {
        next.set(jwk.kid, crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n, e: jwk.e }, format: 'jwk' }));
      } catch {
        /* skip an unusable key */
      }
    }
    if (!next.size) throw new Error('certs endpoint returned no usable RS256 keys');
    return next;
  }

  /** Refresh the key set. `force` (unknown kid) bypasses the cache TTL but not the minimum refresh interval. */
  async function refresh(force) {
    const t = now();
    if (!force && keys.size && t - fetchedAt < cacheTtlMs) return;
    if (t - lastAttemptAt < minRefreshIntervalMs) return;
    if (inflight) return inflight;
    lastAttemptAt = t;
    inflight = (async () => {
      try {
        keys = await fetchKeys();
        fetchedAt = now();
      } catch (err) {
        // Keep the last good key set (keys rotate rarely, and old keys stay valid for a while).
        logger.warn({ err: err.message, keptKeys: keys.size }, 'Could not refresh Cloudflare Access signing keys');
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function verify(token) {
    if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) throw new AccessTokenError('missing or oversized token');
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every((p) => B64URL_RE.test(p))) throw new AccessTokenError('not a compact JWS');
    const [h, p, s] = parts;
    const header = b64json(h, 'header');
    if (header.alg !== 'RS256') throw new AccessTokenError('unexpected algorithm');
    if (typeof header.kid !== 'string' || !header.kid) throw new AccessTokenError('missing key id');

    await refresh(false);
    let key = keys.get(header.kid);
    if (!key) {
      await refresh(true); // possibly a rotated key
      key = keys.get(header.kid);
    }
    if (!key) {
      if (!keys.size) throw new AccessTokenError('no signing keys available', { unavailable: true });
      throw new AccessTokenError('unknown key id');
    }
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
    if (!ok) throw new AccessTokenError('bad signature');

    const claims = b64json(p, 'payload');
    const nowSec = now() / 1000;
    if (claims.iss !== issuer) throw new AccessTokenError('wrong issuer');
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.some((a) => typeof a === 'string' && auds.includes(a))) throw new AccessTokenError('wrong audience');
    if (typeof claims.exp !== 'number') throw new AccessTokenError('missing expiry');
    if (nowSec > claims.exp + clockSkewSec) throw new AccessTokenError('expired');
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > nowSec + clockSkewSec)) throw new AccessTokenError('not yet valid');
    if (claims.iat !== undefined && (typeof claims.iat !== 'number' || claims.iat > nowSec + clockSkewSec)) throw new AccessTokenError('issued in the future');
    return claims;
  }

  return { verify, issuer, certsUrl, _state: () => ({ kids: [...keys.keys()], fetchedAt, lastAttemptAt }) };
}

/** Express middleware: every request must carry a valid Access JWT (header only). */
export function accessGuard(verifier) {
  return async (req, _res, next) => {
    try {
      const claims = await verifier.verify(req.headers['cf-access-jwt-assertion']);
      // Identity for logs/auditing only (service tokens carry common_name; users carry email).
      req.access = { type: claims.type ?? null, subject: claims.sub ?? null, commonName: claims.common_name ?? null };
      next();
    } catch (err) {
      if (!(err instanceof AccessTokenError)) return next(err);
      logger.warn({ reason: err.reason, path: req.path }, 'Cloudflare Access check failed');
      if (err.unavailable) return next(new AppError(503, 'Authentication is temporarily unavailable', { code: 'ACCESS_UNAVAILABLE' }));
      if (!req.headers['cf-access-jwt-assertion']) return next(new AppError(401, 'Authentication required', { code: 'ACCESS_REQUIRED' }));
      next(new AppError(401, 'Authentication failed', { code: 'ACCESS_DENIED' }));
    }
  };
}
