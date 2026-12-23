import fs from 'node:fs';
import path from 'node:path';

/**
 * R1.1 migration commands (used by src/db/migrate.js). Applying migrations is unchanged. Every rollback is explicit:
 *
 * - `status`        lists applied migrations (with their batch), pending ones and the lock. Changes nothing.
 * - `latest`        applies pending migrations (the server also does this when it starts).
 * - `rollback:one`  undoes exactly one migration: the most recent one applied.
 * - `rollback:batch` undoes the whole last batch. `rollback` (the original command) is the same thing.
 * - `unlock`        frees a migration lock left by a crashed run. Changes no table.
 * - `backup`        (R1.3) an online copy of the database (SQLite backup API, safe while the app runs). Changes nothing.
 * - `check`         (R1.3) integrity, migrations, record counts and resume files present. Read-only; counts only.
 *
 * A rollback first shows what it would undo and changes nothing unless `--yes` is given. With NODE_ENV=production it
 * also needs `--allow-production`. Before undoing anything it takes an online backup of the database (SQLite's backup
 * API, safe while the app runs) and stops if the backup fails. Rolling back a migration deletes what that migration
 * added (tables, columns and their data): the backup is the way back.
 */
const TABLE = 'knex_migrations';
const LOCK = 'knex_migrations_lock';

const nameOf = (m) => (typeof m === 'string' ? m : m.name ?? m.file);

export async function migrationStatus(db) {
  const [completed, pending] = await db.migrate.list();
  const hasTable = await db.schema.hasTable(TABLE);
  const rows = hasTable ? await db(TABLE).select('name', 'batch', 'migration_time').orderBy('id') : [];
  const lock = (await db.schema.hasTable(LOCK)) ? await db(LOCK).first('is_locked') : null;
  const done = new Set(completed.map(nameOf));
  return {
    applied: rows.filter((r) => done.has(r.name)).map((r) => ({ name: r.name, batch: r.batch, applied_at: r.migration_time })),
    pending: pending.map(nameOf),
    last_batch: rows.length ? Math.max(...rows.map((r) => r.batch)) : null,
    locked: !!lock?.is_locked,
  };
}

/** What a rollback would undo, newest first. `one`: the most recent applied migration (file order, as Knex does). */
export async function rollbackPlan(db, scope) {
  const s = await migrationStatus(db);
  if (!s.applied.length) return [];
  if (scope === 'one') return [[...s.applied].sort((a, b) => a.name.localeCompare(b.name)).at(-1)];
  return s.applied.filter((m) => m.batch === s.last_batch).reverse();
}

/** An online copy of the database file (consistent while the app writes). Returns its path, or null for :memory:. */
export async function backupDatabase(db, { dir, label = 'backup', now = new Date() } = {}) {
  const conn = await db.client.acquireConnection();
  try {
    if (conn.memory || conn.name === ':memory:') return null;
    const target = dir ?? path.join(path.dirname(conn.name), 'backups');
    fs.mkdirSync(target, { recursive: true, mode: 0o700 });
    const file = path.join(target, `${path.basename(conn.name, path.extname(conn.name))}-${now.toISOString().replace(/[:.]/g, '-')}-${label}.db`);
    await conn.backup(file);
    fs.chmodSync(file, 0o600);
    return file;
  } finally {
    db.client.releaseConnection(conn);
  }
}

/** R1.4: the reason to refuse a database command run as root against a DATA_DIR (null when it may run). */
export function refuseAsRoot({ uid, dataPath }) {
  if (uid !== 0 || !dataPath) return null;
  return 'Refusing to run as root: the database belongs to the app user. In the container run: docker compose exec -u node app node server/src/db/migrate.js <command>';
}

/** Tables counted by `check` (counts only, never contents). */
export const CHECK_TABLES = ['jobs', 'companies', 'contacts', 'outreach', 'email_messages', 'followups', 'email_replies', 'campaigns', 'resume_files', 'applications', 'oauth_tokens', 'tasks'];

/** Integrity and completeness report for a database and its resume folder (used after a restore or a move). */
export async function checkDatabase(db, { uploadPath } = {}) {
  const integrity = (await db.raw('PRAGMA integrity_check'))[0]?.integrity_check;
  const foreignKeyProblems = (await db.raw('PRAGMA foreign_key_check')).length;
  const journal = (await db.raw('PRAGMA journal_mode'))[0]?.journal_mode;
  const status = await migrationStatus(db);
  const counts = {};
  for (const t of CHECK_TABLES) counts[t] = (await db.schema.hasTable(t)) ? Number((await db(t).count({ n: '*' }).first()).n) : null;
  let resumes = null;
  if (uploadPath && (await db.schema.hasTable('resume_files'))) {
    const dir = path.join(uploadPath, 'resumes');
    const stored = (await db('resume_files').pluck('stored_path')).map((p) => path.basename(p));
    const present = fs.existsSync(dir) ? new Set(fs.readdirSync(dir)) : new Set();
    resumes = { records: stored.length, files: present.size, missing: stored.filter((f) => !present.has(f)).length };
  }
  const ok = integrity === 'ok' && foreignKeyProblems === 0 && !status.locked && (!resumes || resumes.missing === 0);
  return { ok, integrity, foreign_key_problems: foreignKeyProblems, journal_mode: journal, applied: status.applied.length, pending: status.pending.length, locked: status.locked, counts, resumes };
}

/**
 * Run a command. Returns { code, lines } (exit code and what to print); never calls process.exit, so it can be tested.
 * `flags`: { yes, allowProduction }; `env`: { production }.
 */
export async function runMigrationCommand(db, command, { flags = {}, env = {}, backupDir, now, uploadPath } = {}) {
  const lines = [];
  const out = (s) => lines.push(s);
  switch (command) {
    case 'latest': {
      const [batch, files] = await db.migrate.latest();
      out(files.length ? `Batch ${batch}: ${files.join(', ')}` : 'Already up to date');
      return { code: 0, lines };
    }
    case 'status': {
      const s = await migrationStatus(db);
      out(`Applied: ${s.applied.length} migration(s)${s.last_batch ? `, last batch ${s.last_batch}` : ''}`);
      for (const m of s.applied) out(`  [batch ${m.batch}] ${m.name}`);
      out(`Pending: ${s.pending.length}`);
      for (const p of s.pending) out(`  ${p}`);
      if (s.locked) out('LOCKED: a migration run did not finish. Make sure no server or migration is running, then run migrate:unlock.');
      return { code: 0, lines };
    }
    case 'backup': {
      const file = await backupDatabase(db, { dir: flags.out || backupDir, label: 'manual', now });
      if (!file) {
        out('Nothing to back up: the database is in memory.');
        return { code: 1, lines };
      }
      out(`Backup: ${file}`);
      out('This copies the database only. Copy the uploads folder (resumes) and keep .env (TOKEN_ENCRYPTION_KEY) privately as well.');
      return { code: 0, lines };
    }
    case 'check': {
      const r = await checkDatabase(db, { uploadPath });
      out(`Integrity: ${r.integrity}; foreign key problems: ${r.foreign_key_problems}; journal: ${r.journal_mode}`);
      out(`Migrations: ${r.applied} applied, ${r.pending} pending${r.locked ? ', LOCKED' : ''}`);
      out(`Records: ${Object.entries(r.counts).map(([t, n]) => `${t}=${n ?? '-'}`).join(' ')}`);
      if (r.resumes) out(`Resume files: ${r.resumes.records} recorded, ${r.resumes.files} present, ${r.resumes.missing} missing`);
      out(r.ok ? 'OK' : 'PROBLEM: see above');
      return { code: r.ok ? 0 : 1, lines };
    }
    case 'unlock': {
      await db.migrate.forceFreeMigrationsLock();
      out('Migration lock freed. No table was changed.');
      return { code: 0, lines };
    }
    case 'rollback':
    case 'rollback:batch':
    case 'rollback:one': {
      const scope = command === 'rollback:one' ? 'one' : 'batch';
      const plan = await rollbackPlan(db, scope);
      if (!plan.length) {
        out('Nothing to roll back');
        return { code: 0, lines };
      }
      out(`This would undo ${plan.length} migration(s), newest first, and delete what they added (tables, columns and their data):`);
      for (const m of plan) out(`  [batch ${m.batch}] ${m.name}`);
      const total = (await migrationStatus(db)).applied.length;
      if (scope === 'batch' && plan.length === total) out(`That is EVERY migration: all tables and all data would be deleted.`);
      if (env.production && !flags.allowProduction) {
        out('Refused: NODE_ENV=production. Restore a backup instead, or add --allow-production if you really mean it.');
        return { code: 2, lines };
      }
      if (!flags.yes) {
        out('Nothing was changed. Add --yes to go ahead (a backup is taken first).');
        return { code: 1, lines };
      }
      let backup;
      try {
        backup = await backupDatabase(db, { dir: backupDir, label: `pre-${command.replace(':', '-')}`, now });
      } catch (err) {
        out(`Refused: the backup failed (${err.code ?? err.message}). Nothing was changed.`);
        return { code: 3, lines };
      }
      if (backup) out(`Backup: ${backup}`);
      const done = [];
      if (scope === 'one') {
        const [, files] = await db.migrate.down({ name: plan[0].name });
        done.push(...files);
      } else {
        const [, files] = await db.migrate.rollback();
        done.push(...files);
      }
      out(`Rolled back: ${done.join(', ')}`);
      out('The server applies pending migrations again when it starts. To undo this rollback, restore the backup.');
      return { code: 0, lines };
    }
    default:
      out(`Unknown command: ${command}. Use latest, status, rollback:one, rollback:batch, unlock, backup or check.`);
      return { code: 64, lines };
  }
}
