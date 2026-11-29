import fs from 'node:fs';
import { beforeEach, afterAll } from 'vitest';
import { getDb, closeDb } from '../src/db/connection.js';
import { getAiProvider } from '../src/ai/index.js';
import { env } from '../src/config/env.js';

// Fresh in-memory schema and a clean mock AI queue for every test.
beforeEach(async () => {
  const db = getDb();
  await db.migrate.rollback(undefined, true);
  await db.migrate.latest();
  getAiProvider().reset();
});

afterAll(async () => {
  await closeDb();
  fs.rmSync(env.UPLOAD_PATH, { recursive: true, force: true });
});
