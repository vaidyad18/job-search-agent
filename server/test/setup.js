import { beforeEach, afterAll } from 'vitest';
import { getDb, closeDb } from '../src/db/connection.js';

// Fresh in-memory schema for every test.
beforeEach(async () => {
  const db = getDb();
  await db.migrate.rollback(undefined, true);
  await db.migrate.latest();
});

afterAll(async () => {
  await closeDb();
});
