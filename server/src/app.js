import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { env, SERVER_ROOT } from './config/env.js';
import { logger } from './config/logger.js';
import { createHostGuard, csrfGuard, rejectCloudflareTraffic } from './middleware/localOnly.js';
import { accessGuard, createAccessVerifier } from './middleware/cloudflareAccess.js';
import { proxyAuthGuard } from './middleware/proxyAuth.js';
import { accessRequired } from './config/deployment.js';
import { createSessionAuth, noAuthRouter, CSRF_TOKEN_HEADER } from './middleware/sessionAuth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import apiRoutes from './routes/index.js';

/**
 * Manual discovery runs (POST /api/job-discovery/run, /sources/:id/run, /sources/:id/retry) each queue a task that
 * fetches public job boards; POST /api/jobs/:id/people/runs queues a people-discovery task (M7.2). Identical requests are already deduplicated; this caps how many can be queued at all.
 * Unlike the general /api limits it is active in every environment (tests included), and it sits after sign-in and
 * the CSRF checks, so only accepted requests from the signed-in user count against it.
 */
export const DISCOVERY_RUN_LIMIT = Object.freeze({ perMinute: 15, perHour: 120 });
const DISCOVERY_RUN_PATH = /^\/(?:job-discovery\/(?:run|sources\/[^/]+\/(?:run|retry))|jobs\/[^/]+\/people\/runs)\/?$/;

/**
 * Per-contact provider actions (POST /api/contacts/:id/find-email, /check-deliverability) can cost paid credits. Like
 * the discovery limit: active in every environment and after sign-in and CSRF. Previews (GET) are not limited by it.
 */
export const PROVIDER_ACTION_LIMIT = Object.freeze({ perMinute: 10, perHour: 60 });
const PROVIDER_ACTION_PATH = /^\/contacts\/[^/]+\/(?:find-email|check-deliverability)\/?$/;

function createProviderActionLimiter({ perMinute, perHour }) {
  const message = { error: { code: 'RATE_LIMITED', message: 'Too many email-provider requests. Wait a few minutes before trying again.' } };
  const options = { standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: () => 'provider-actions', validate: { xForwardedForHeader: false }, message };
  const skip = (req) => !(req.method === 'POST' && PROVIDER_ACTION_PATH.test(req.path));
  const minute = rateLimit({ ...options, windowMs: 60_000, limit: perMinute, skip, identifier: 'provider-actions-minute' });
  const hour = rateLimit({ ...options, windowMs: 3_600_000, limit: perHour, skip, identifier: 'provider-actions-hour' });
  return [minute, hour];
}

/** Targeting edits (PUT /api/jobs/:id/people/targeting, M7.4): cheap, but limited like other writes, in every environment. */
export const TARGETING_EDIT_LIMIT = Object.freeze({ perMinute: 30, perHour: 300 });
const TARGETING_PATH = /^\/jobs\/[^/]+\/people\/targeting\/?$/;
function createTargetingLimiter({ perMinute, perHour }) {
  const message = { error: { code: 'RATE_LIMITED', message: 'Too many targeting changes. Wait a minute before saving again.' } };
  const options = { standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: () => 'targeting-edits', validate: { xForwardedForHeader: false }, message };
  const skip = (req) => !(req.method === 'PUT' && TARGETING_PATH.test(req.path));
  return [rateLimit({ ...options, windowMs: 60_000, limit: perMinute, skip, identifier: 'targeting-minute' }), rateLimit({ ...options, windowMs: 3_600_000, limit: perHour, skip, identifier: 'targeting-hour' })];
}

/** Bulk review and bulk shortlist of a job's people (M7.5): each call can touch up to 100 people. */
export const PEOPLE_BULK_LIMIT = Object.freeze({ perMinute: 20, perHour: 200 });
const PEOPLE_BULK_PATH = /^\/jobs\/[^/]+\/contacts\/(review|selection)\/?$/;
function createPeopleBulkLimiter({ perMinute, perHour }) {
  const message = { error: { code: 'RATE_LIMITED', message: 'Too many bulk changes. Wait a minute before trying again.' } };
  const options = { standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: () => 'people-bulk', validate: { xForwardedForHeader: false }, message };
  const skip = (req) => !(req.method === 'POST' && PEOPLE_BULK_PATH.test(req.path));
  return [rateLimit({ ...options, windowMs: 60_000, limit: perMinute, skip, identifier: 'people-bulk-minute' }), rateLimit({ ...options, windowMs: 3_600_000, limit: perHour, skip, identifier: 'people-bulk-hour' })];
}

/** Reply checks (POST /api/replies/sync, M8.3): each reads up to 200 Gmail threads. Every environment, after sign-in and CSRF. */
export const REPLY_SYNC_LIMIT = Object.freeze({ perMinute: 6, perHour: 60 });
const REPLY_SYNC_PATH = /^\/replies\/sync\/?$/;
function createReplySyncLimiter({ perMinute, perHour }) {
  const message = { error: { code: 'RATE_LIMITED', message: 'Too many reply checks. Wait a few minutes before checking again.' } };
  const options = { standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: () => 'reply-sync', validate: { xForwardedForHeader: false }, message };
  const skip = (req) => !(req.method === 'POST' && REPLY_SYNC_PATH.test(req.path));
  return [rateLimit({ ...options, windowMs: 60_000, limit: perMinute, skip, identifier: 'reply-sync-minute' }), rateLimit({ ...options, windowMs: 3_600_000, limit: perHour, skip, identifier: 'reply-sync-hour' })];
}

function createDiscoveryRunLimiter({ perMinute, perHour }) {
  const message = { error: { code: 'RATE_LIMITED', message: 'Too many discovery runs requested. Runs already queued will still happen; wait a few minutes before starting more.' } };
  const options = { standardHeaders: 'draft-8', legacyHeaders: false, keyGenerator: () => 'discovery-runs', validate: { xForwardedForHeader: false }, message };
  const skip = (req) => !(req.method === 'POST' && DISCOVERY_RUN_PATH.test(req.path));
  const minute = rateLimit({ ...options, windowMs: 60_000, limit: perMinute, skip });
  const hour = rateLimit({ ...options, windowMs: 3_600_000, limit: perHour, skip, identifier: 'discovery-runs-hour' });
  return [minute, hour];
}

/**
 * Options (tests only; the server uses the environment):
 *   allowedHosts — extra Host names (ALLOWED_HOSTS); access — { teamDomain, audiences } (CF_ACCESS_*) or null;
 *   proxySecret — PROXY_SHARED_SECRET or null; production — NODE_ENV === 'production';
 *   accessVerifier — a prebuilt verifier (e.g. with test keys);
 *   auth — { passwordHash, sessionSecret, ttlMs } (APP_PASSWORD_HASH, SESSION_SECRET, SESSION_TTL_HOURS) or null;
 *   sessionFile — where sessions are saved (default: sessions.json next to the database; none for an in-memory DB);
 *   clientOrigin — the app's origin (CLIENT_ORIGIN); now / loginLimit — test clock and sign-in limits;
 *   discoveryRunLimit — { perMinute, perHour } for manual discovery runs (default DISCOVERY_RUN_LIMIT).
 *   providerActionLimit — { perMinute, perHour } for per-contact provider actions (default PROVIDER_ACTION_LIMIT).
 *   targetingLimit — { perMinute, perHour } for targeting edits (default TARGETING_EDIT_LIMIT).
 *   peopleBulkLimit — { perMinute, perHour } for bulk review / shortlist of a job's people (default PEOPLE_BULK_LIMIT).
 *   replySyncLimit — { perMinute, perHour } for reply checks (default REPLY_SYNC_LIMIT).
 */
export function createApp({
  allowedHosts = env.ALLOWED_HOST_LIST,
  access = env.ACCESS,
  proxySecret = env.PROXY_SECRET,
  production = env.NODE_ENV === 'production',
  accessVerifier,
  auth = env.AUTH,
  sessionFile = env.DATABASE_PATH === ':memory:' ? null : path.join(path.dirname(env.DATABASE_PATH), 'sessions.json'),
  clientOrigin = env.CLIENT_ORIGIN,
  now,
  loginLimit,
  discoveryRunLimit = DISCOVERY_RUN_LIMIT,
  providerActionLimit = PROVIDER_ACTION_LIMIT,
  targetingLimit = TARGETING_EDIT_LIMIT,
  peopleBulkLimit = PEOPLE_BULK_LIMIT,
  replySyncLimit = REPLY_SYNC_LIMIT,
} = {}) {
  // Fail closed: production, or any non-local host, must have sign-in AND a proxy credential (env.js also refuses to start).
  if (accessRequired({ production, allowedHosts })) {
    if (!auth) throw new Error('Sign-in (APP_PASSWORD_HASH + SESSION_SECRET) is required in production or when ALLOWED_HOSTS is set');
    if (!access && !proxySecret) throw new Error('A proxy credential (PROXY_SHARED_SECRET and/or Cloudflare Access) is required in production or when ALLOWED_HOSTS is set');
  }
  const sessionAuth = auth ? createSessionAuth({ config: auth, secureCookies: production || allowedHosts.length > 0, clientOrigin, storeFile: sessionFile, now, loginLimit }) : null;

  const app = express();
  const discoveryRunLimiter = [...createDiscoveryRunLimiter(discoveryRunLimit), ...createProviderActionLimiter(providerActionLimit), ...createTargetingLimiter(targetingLimit), ...createPeopleBulkLimiter(peopleBulkLimit), ...createReplySyncLimiter(replySyncLimit)];
  app.disable('x-powered-by');
  // Forwarded headers (X-Forwarded-For etc.) are never trusted: behind the tunnel every request shares one rate-limit
  // bucket, which is stricter, and nothing a caller sends can change how it is identified.
  app.set('trust proxy', false);

  app.use(createHostGuard(allowedHosts));
  // The proxy credential comes first: nothing below (static files included) is served without it. When both are
  // configured, both are required. The user's own sign-in (session) is checked for every /api route below.
  if (proxySecret) app.use(proxyAuthGuard(proxySecret));
  if (access) app.use(accessGuard(accessVerifier ?? createAccessVerifier(access)));
  if (!proxySecret && !access) app.use(rejectCloudflareTraffic);
  app.use(helmet());
  app.use(
    cors({
      origin: [clientOrigin],
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'X-Requested-With', CSRF_TOKEN_HEADER],
    })
  );
  if (!env.isTest) {
    // Minimal access log: method, path, status, duration. Never bodies, query strings or headers.
    app.use((req, res, next) => {
      const start = Date.now();
      res.on('finish', () => logger.info({ method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - start }, 'request'));
      next();
    });
    // validate.xForwardedForHeader: off — the header is deliberately ignored (trust proxy is false), not a misconfiguration.
    const validate = { xForwardedForHeader: false };
    app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false, validate }));
    // Stricter limit on endpoints that call the AI provider or fetch external sites (protects free-tier quotas).
    const expensive = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false, validate, message: { error: { code: 'RATE_LIMITED', message: 'Too many AI/fetch requests — wait a minute.' } } });
    app.use(['/api/jobs/extract', '/api/jobs/fetch-description', '/api/jobs/:id/discover', '/api/outreach/generate', '/api/jobs/:id/campaign/prepare', '/api/outreach/:id/regenerate', '/api/followups/:id/generate', '/api/profile/resumes/:id/extract'], expensive);
  }
  app.use(express.json({ limit: '1mb' }));
  if (sessionAuth) {
    // Order: X-Requested-With → same origin → (sign-in routes) → valid session + CSRF token → everything else.
    app.use('/api', csrfGuard, sessionAuth.originGuard);
    app.use('/api/auth', sessionAuth.router);
    app.use('/api', sessionAuth.requireSession, discoveryRunLimiter, apiRoutes);
  } else {
    app.use('/api', csrfGuard);
    app.use('/api/auth', noAuthRouter());
    app.use('/api', discoveryRunLimiter, apiRoutes);
  }

  // Serve the built client (npm run build) so `npm start` runs everything on one port.
  const dist = path.resolve(SERVER_ROOT, '../client/dist');
  if (!env.isTest && fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
