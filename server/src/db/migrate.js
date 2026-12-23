import { env } from '../config/env.js';
import { getDb, closeDb } from './connection.js';
import { refuseAsRoot, runMigrationCommand } from './migrationCommands.js';

// Usage: node src/db/migrate.js <latest|status|rollback:one|rollback:batch|rollback|unlock|backup|check> [--yes] [--allow-production] [--out DIR]
// See src/db/migrationCommands.js. Rollbacks preview first and change nothing without --yes; a backup is taken first.
const [command = 'latest', ...args] = process.argv.slice(2);
const outAt = args.indexOf('--out');
const flags = { yes: args.includes('--yes'), allowProduction: args.includes('--allow-production'), out: outAt >= 0 ? args[outAt + 1] : undefined };
// R1.4: on the server (DATA_DIR set) the database files belong to the app user. Run as root, SQLite could create WAL or
// backup files the app can no longer open, so refuse: use `docker compose exec -u node app ...`.
const asRoot = refuseAsRoot({ uid: process.getuid?.(), dataPath: env.DATA_PATH });
if (asRoot) {
  console.error(asRoot);
  process.exit(77);
}
const db = getDb();
try {
  const { code, lines } = await runMigrationCommand(db, command, { flags, env: { production: env.NODE_ENV === 'production' }, uploadPath: env.UPLOAD_PATH });
  for (const l of lines) (code ? console.error : console.log)(l);
  process.exitCode = code;
} catch (err) {
  console.error(`Migration command failed: ${err.message}`);
  console.error('A run of migrations is one transaction: if one fails, the whole run is undone and nothing is half-applied. Run migrate:status.');
  process.exitCode = 1;
} finally {
  await closeDb();
}
