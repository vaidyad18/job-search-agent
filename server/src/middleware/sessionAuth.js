import { Router } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { AppError } from '../utils/errors.js';
import { logger } from '../config/logger.js';
import { verifyPassword } from '../auth/password.js';
import { createSessionStore } from '../auth/sessionStore.js';

/**
 * Single-user password login (replaces Cloudflare Access for the free setup).
 *
 *   GET  /api/auth/session  → { required, authenticated, csrfToken?, expiresAt? } (always 200)
 *   POST /api/auth/login    { password } → sets the session cookie; rotates any previous session
 *   POST /api/auth/logout   → deletes the session and clears the cookie
 * Every other /api route requires a valid session (401 AUTH_REQUIRED) and, for state-changing methods, the session's
 * CSRF token in X-CSRF-Token (403 CSRF_REJECTED). State-changing requests (login included) must also come from
 * CLIENT_ORIGIN (Origin header), on top of the existing X-Requested-With check.
 *
 * Cookie: HttpOnly, SameSite=Lax (sent on the top-level redirect back from Google, so Gmail OAuth keeps the session),
 * Path=/, no Domain. In production (or whenever ALLOWED_HOSTS is set, i.e. behind HTTPS) it is Secure and named with the __Host- prefix, which browsers only accept when it is
 * Secure, Path=/ and has no Domain — it can't be set or overridden by another subdomain.
 *
 * Nothing here logs passwords, cookies or headers.
 */
export const CSRF_TOKEN_HEADER = 'x-csrf-token';
export const sessionCookieName = (secure) => (secure ? '__Host-jsa_session' : 'jsa_session');
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

const authError = (status, code, message) => new AppError(status, message, { code });

export function createSessionAuth({ config, secureCookies, clientOrigin, storeFile = null, now = () => Date.now(), loginLimit = {} }) {
  const store = createSessionStore({ secret: config.sessionSecret, passwordFingerprintSource: config.passwordHash.encoded, ttlMs: config.ttlMs, file: storeFile, now, onSaveError: (err) => logger.warn({ code: err.code }, 'Could not save sessions file; sessions will not survive a restart') });
  const cookieName = sessionCookieName(secureCookies);
  const allowedOrigin = new URL(clientOrigin).origin;

  const baseAttrs = `Path=/; HttpOnly; SameSite=Lax${secureCookies ? '; Secure' : ''}`;
  const setCookie = (res, token, expiresAt) =>
    res.append('Set-Cookie', `${cookieName}=${token}; ${baseAttrs}; Max-Age=${Math.max(0, Math.round((expiresAt - now()) / 1000))}; Expires=${new Date(expiresAt).toUTCString()}`);
  const clearCookie = (res) => res.append('Set-Cookie', `${cookieName}=; ${baseAttrs}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`);

  const currentSession = (req) => {
    const token = readCookie(req.headers.cookie, cookieName);
    return token ? { token, session: store.get(token) } : { token: null, session: null };
  };

  const noStore = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };

  /** State-changing requests must come from the app's own origin (in addition to X-Requested-With and CSRF tokens). */
  function originGuard(req, _res, next) {
    if (SAFE_METHODS.has(req.method)) return next();
    if (req.headers.origin !== allowedOrigin) return next(authError(403, 'CSRF_REJECTED', 'Request origin not allowed'));
    next();
  }

  // Per client (the Pages Function passes the visitor's IP, authenticated by the proxy secret) and a global backstop.
  // Only failed attempts count. Behind a proxy without that header every request shares one bucket.
  const clientKey = (req) => req.proxyClientIp || ipKeyGenerator(req.ip || '0.0.0.0');
  const limitHandler = (_req, _res, next) => next(authError(429, 'LOGIN_RATE_LIMITED', 'Too many sign-in attempts. Wait a few minutes and try again.'));
  const perClient = rateLimit({ windowMs: loginLimit.windowMs ?? 15 * 60_000, limit: loginLimit.perClient ?? 5, skipSuccessfulRequests: true, keyGenerator: clientKey, handler: limitHandler, standardHeaders: 'draft-8', legacyHeaders: false, validate: { xForwardedForHeader: false } });
  const global = rateLimit({ windowMs: loginLimit.windowMs ?? 15 * 60_000, limit: loginLimit.global ?? 30, skipSuccessfulRequests: true, keyGenerator: () => 'global', handler: limitHandler, standardHeaders: false, legacyHeaders: false, validate: { xForwardedForHeader: false } });

  const router = Router();
  router.use(noStore);

  router.get('/session', (req, res) => {
    const { token, session } = currentSession(req);
    if (token && !session) clearCookie(res);
    res.json(session ? { required: true, authenticated: true, csrfToken: session.csrfToken, expiresAt: new Date(session.expiresAt).toISOString() } : { required: true, authenticated: false });
  });

  router.post('/login', perClient, global, async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const ok = await verifyPassword(password, config.passwordHash);
    if (!ok) {
      logger.warn('Sign-in failed');
      throw authError(401, 'LOGIN_FAILED', 'Incorrect password');
    }
    // Rotate: whatever session the browser had is discarded; a fresh id is always issued.
    const { session: previous } = currentSession(req);
    if (previous) store.destroy(previous.id);
    const created = store.create();
    setCookie(res, created.token, created.expiresAt);
    logger.info('Signed in');
    res.json({ required: true, authenticated: true, csrfToken: created.csrfToken, expiresAt: new Date(created.expiresAt).toISOString() });
  });

  router.post('/logout', (req, res) => {
    const { session } = currentSession(req);
    if (session) {
      if (!store.checkCsrf(session, req.headers[CSRF_TOKEN_HEADER])) throw authError(403, 'CSRF_REJECTED', 'Missing or invalid CSRF token');
      store.destroy(session.id);
    }
    clearCookie(res);
    res.status(204).end();
  });

  /** Everything else under /api needs a valid session; state-changing requests also need its CSRF token. */
  function requireSession(req, res, next) {
    const { token, session } = currentSession(req);
    if (!session) {
      if (token) clearCookie(res);
      // Google sends the browser back here as a page load: show the app, not raw JSON. The OAuth state is left alone
      // (it expires on its own), nothing is exchanged and nothing is connected.
      if (req.method === 'GET' && req.path === '/gmail/oauth/callback') {
        const back = new URL('/settings', allowedOrigin);
        back.searchParams.set('gmail', 'error');
        back.searchParams.set('reason', 'You were signed out. Sign in, then connect Gmail again.');
        return res.redirect(back.toString());
      }
      return next(authError(401, 'AUTH_REQUIRED', 'Sign in to continue'));
    }
    if (!SAFE_METHODS.has(req.method) && !store.checkCsrf(session, req.headers[CSRF_TOKEN_HEADER])) {
      return next(authError(403, 'CSRF_REJECTED', 'Missing or invalid CSRF token'));
    }
    req.session = { expiresAt: session.expiresAt };
    next();
  }

  return { router, requireSession, originGuard, cookieName, store };
}

/** Local mode (no password configured): the client is told no sign-in is needed. Login/logout don't exist. */
export function noAuthRouter() {
  const router = Router();
  router.get('/session', (_req, res) => res.set('Cache-Control', 'no-store').json({ required: false, authenticated: false }));
  router.all(['/login', '/logout'], (_req, _res, next) => next(authError(404, 'AUTH_NOT_CONFIGURED', 'Sign-in is not configured on this server')));
  return router;
}
