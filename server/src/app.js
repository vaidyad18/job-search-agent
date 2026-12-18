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
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import apiRoutes from './routes/index.js';

/**
 * Options (tests only; the server uses the environment):
 *   allowedHosts — extra Host names (ALLOWED_HOSTS); access — { teamDomain, audiences } (CF_ACCESS_*) or null;
 *   proxySecret — PROXY_SHARED_SECRET or null; production — NODE_ENV === 'production';
 *   accessVerifier — a prebuilt verifier (e.g. with test keys).
 */
export function createApp({
  allowedHosts = env.ALLOWED_HOST_LIST,
  access = env.ACCESS,
  proxySecret = env.PROXY_SECRET,
  production = env.NODE_ENV === 'production',
  accessVerifier,
} = {}) {
  // Fail closed: production, or any non-local host, must have authentication (env.js also refuses to start).
  if (accessRequired({ production, allowedHosts }) && !access && !proxySecret) {
    throw new Error('Authentication (PROXY_SHARED_SECRET and/or Cloudflare Access) is required in production or when ALLOWED_HOSTS is set');
  }

  const app = express();
  app.disable('x-powered-by');
  // Forwarded headers (X-Forwarded-For etc.) are never trusted: behind the tunnel every request shares one rate-limit
  // bucket, which is stricter, and nothing a caller sends can change how it is identified.
  app.set('trust proxy', false);

  app.use(createHostGuard(allowedHosts));
  // Authentication comes first: nothing below (static files included) is served without it. When both are configured,
  // both are required.
  if (proxySecret) app.use(proxyAuthGuard(proxySecret));
  if (access) app.use(accessGuard(accessVerifier ?? createAccessVerifier(access)));
  if (!proxySecret && !access) app.use(rejectCloudflareTraffic);
  app.use(helmet());
  app.use(
    cors({
      origin: [env.CLIENT_ORIGIN],
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'X-Requested-With'],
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
  app.use('/api', csrfGuard, apiRoutes);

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
