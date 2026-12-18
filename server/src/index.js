import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { migrateLatest, closeDb } from './db/connection.js';
import { createApp } from './app.js';
import { closeBrowser } from './services/jobs/browserRender.js';

await migrateLatest();
const server = createApp().listen(env.PORT, env.HOST, () => {
  logger.info(`API listening on http://${env.HOST}:${env.PORT}`);
});

async function shutdown(signal) {
  logger.info(`${signal} received, shutting down`);
  server.close(async () => {
    await closeBrowser();
    await closeDb();
    process.exit(0);
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
