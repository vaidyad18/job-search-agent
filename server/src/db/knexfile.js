import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env } from '../config/env.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export function buildKnexConfig(filename = env.DATABASE_PATH) {
  // Created owner-only (R1.3); an existing folder is left as it is.
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  return {
    client: 'better-sqlite3',
    connection: { filename },
    useNullAsDefault: true,
    // M8.5: an error's message keeps the SQL with `?` placeholders, never the bound values (addresses, names, message
    // text), so an unexpected database error can't write personal data into the server log.
    compileSqlOnError: false,
    pool: {
      // A single connection: SQLite serialises writes anyway, and :memory: DBs are per-connection.
      min: 1,
      max: 1,
      afterCreate(conn, done) {
        conn.pragma('foreign_keys = ON');
        if (filename !== ':memory:') conn.pragma('journal_mode = WAL');
        conn.pragma('busy_timeout = 5000');
        done();
      },
    },
    migrations: { directory: path.join(here, 'migrations'), loadExtensions: ['.js'] },
  };
}

export default buildKnexConfig();
