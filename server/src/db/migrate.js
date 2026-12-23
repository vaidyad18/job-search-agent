import { env } from '../config/env.js';
import { getDb, closeDb } from './connection.js';
import { runMigrationCommand } from './migrationCommands.js';

// Usage: node src/db/migrate.js <latest|status|rollback:one|rollback:batch|rollback|unlock> [--yes] [--allow-production]
// See src/db/migrationCommands.js. Rollbacks preview first and change nothing without --yes; a backup is taken first.
const [command = 'latest', ...args] = process.argv.slice(2);
const flags = { yes: args.includes('--yes'), allowProduction: args.includes('--allow-production') };
const db = getDb();
try {
  const { code, lines } = await runMigrationCommand(db, command, { flags, env: { production: env.NODE_ENV === 'production' } });
  for (const l of lines) (code ? console.error : console.log)(l);
  process.exitCode = code;
} catch (err) {
  console.error(`Migration command failed: ${err.message}`);
  console.error('A run of migrations is one transaction: if one fails, the whole run is undone and nothing is half-applied. Run migrate:status.');
  process.exitCode = 1;
} finally {
  await closeDb();
}
