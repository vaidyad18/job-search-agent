import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { migrateLatest, closeDb } from './db/connection.js';
import { createApp } from './app.js';
import { preparePrivateDataDir } from './config/dataDir.js';
import { closeBrowser } from './services/jobs/browserRender.js';
import { getTaskRunner } from './tasks/index.js';

// R1.3: on a cloud volume (DATA_DIR), the data folders exist and are private before the database opens.
preparePrivateDataDir({ dataPath: env.DATA_PATH, uploadPath: env.UPLOAD_PATH, log: (o, m) => logger.warn(o, m) });
await migrateLatest();
// Express 5 passes a bind failure (e.g. EADDRINUSE) to this callback instead of throwing: treat it as fatal rather
// than reporting "listening" for a server that is not.
const server = createApp().listen(env.PORT, env.HOST, async (err) => {
  if (err) {
    logger.fatal({ code: err.code }, `API could not listen on ${env.HOST}:${env.PORT}: ${err.code ?? err.message}`);
    await closeDb().catch(() => {});
    process.exit(1);
  }
  logger.info(`API listening on http://${env.HOST}:${env.PORT}`);
  // Background tasks run in this process but outside request handling (see src/tasks/runner.js); only once serving.
  if (env.TASK_RUNNER === 'on') getTaskRunner().start();
  else logger.info('Task runner disabled (TASK_RUNNER=off); queued tasks will wait');
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down`);
  // Stop claiming tasks right away; the current one gets up to 10 s to finish.
  const runnerStopped = getTaskRunner().stop({ graceMs: 10_000 });
  server.close(async () => {
    await runnerStopped;
    await closeBrowser();
    await closeDb();
    process.exit(0);
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
