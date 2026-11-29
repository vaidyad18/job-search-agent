import knexFactory from 'knex';
import { buildKnexConfig } from './knexfile.js';

let instance;

export function getDb() {
  if (!instance) instance = knexFactory(buildKnexConfig());
  return instance;
}

/** Test helper: replace the shared instance (e.g. with an in-memory DB). */
export function setDb(db) {
  instance = db;
}

export async function closeDb() {
  if (instance) await instance.destroy();
  instance = undefined;
}

export async function migrateLatest(db = getDb()) {
  return db.migrate.latest();
}
