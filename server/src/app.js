import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { env } from './config/env.js';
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
    app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
  }
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', csrfGuard, apiRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
