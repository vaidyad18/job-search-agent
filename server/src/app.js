import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { env, SERVER_ROOT } from './config/env.js';
import { logger } from './config/logger.js';
import { hostGuard, csrfGuard } from './middleware/localOnly.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import apiRoutes from './routes/index.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use(hostGuard);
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
    app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
    // Stricter limit on endpoints that call the AI provider or fetch external sites (protects free-tier quotas).
    const expensive = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many AI/fetch requests — wait a minute.' } } });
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
