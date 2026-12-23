/**
 * R1.1 migration safety: status, applying, rolling back exactly one migration, a whole batch only when asked, the
 * preview-then-confirm rule, the production guard, the automatic backup (and refusing when it fails), recovery from a
 * failed migration and a leftover lock, and the CLI exit codes. Each test uses its own temporary database file with
 * synthetic records; the shared test database and any real database are never touched.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import knexFactory from 'knex';
import Database from 'better-sqlite3';
import { buildKnexConfig } from '../src/db/knexfile.js';
import { migrationStatus, rollbackPlan, runMigrationCommand, backupDatabase } from '../src/db/migrationCommands.js';

const run = promisify(execFile);
const SERVER = path.resolve(import.meta.dirname, '..');
const FILES = fs.readdirSync(path.join(SERVER, 'src/db/migrations')).filter((f) => f.endsWith('.js')).sort();
const LAST = FILES.at(-1);

let dir;
let db;
const open = (file = path.join(dir, 'app.db'), extra = {}) => knexFactory({ ...buildKnexConfig(file), ...extra });
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-migrations-'));
  db = open();
});
afterEach(async () => {
  await db?.destroy();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function seed(k = db) {
  const [c] = await k('companies').insert({ name: 'Synthetic Co', normalized_name: 'synthetic co' });
  const [j] = await k('jobs').insert({ company_id: c, title: 'Backend Engineer' });
  const [p] = await k('contacts').insert({ company_id: c, full_name: 'Test Person', normalized_name: 'test person', email: 'test.person@example.test', review_status: 'approved' });
  const [o] = await k('outreach').insert({ job_id: j, contact_id: p, channel: 'email', message_type: 'recruiter_outreach', tone: 'professional', body: 'Synthetic.', status: 'sent', sent_at: '2027-01-05 10:00:00' });
  await k('email_messages').insert({ outreach_id: o, idempotency_key: 'r1-k1', to_email: 'test.person@example.test', body: 'Synthetic.', status: 'sent', sent_at: '2027-01-05 10:00:00' });
  return { c, j, p, o };
}
const counts = async (k = db) => Object.fromEntries(await Promise.all(['companies', 'jobs', 'contacts', 'outreach', 'email_messages'].map(async (t) => [t, Number((await k(t).count({ n: '*' }).first()).n)])));
const cmd = (command, flags = {}, env = {}) => runMigrationCommand(db, command, { flags, env, backupDir: path.join(dir, 'backups') });

describe('R1.1 status and applying', () => {
  it('status lists pending, then applied migrations with their batch, and changes nothing', async () => {
    let s = await migrationStatus(db);
    expect(s).toMatchObject({ applied: [], last_batch: null, locked: false });
    expect(s.pending).toEqual(FILES);
    const r = await cmd('latest');
    expect(r).toMatchObject({ code: 0 });
    s = await migrationStatus(db);
    expect(s.applied.map((m) => m.name)).toEqual(FILES);
    expect(new Set(s.applied.map((m) => m.batch))).toEqual(new Set([1]));
    expect(s.pending).toEqual([]);
    expect((await cmd('status')).lines[0]).toBe(`Applied: ${FILES.length} migration(s), last batch 1`);
    expect((await cmd('latest')).lines).toEqual(['Already up to date']);
  });
});

describe('R1.1 rolling back', () => {
  beforeEach(async () => {
    await db.migrate.latest();
    await seed();
  });

  it('rollback:one previews the single newest migration and changes nothing without --yes', async () => {
    const before = await counts();
    const r = await cmd('rollback:one');
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toContain(`[batch 1] ${LAST}`);
    expect(r.lines.at(-1)).toBe('Nothing was changed. Add --yes to go ahead (a backup is taken first).');
    expect((await migrationStatus(db)).applied).toHaveLength(FILES.length);
    expect(await counts()).toEqual(before);
    expect(fs.existsSync(path.join(dir, 'backups'))).toBe(false);
  });

  it('rollback:one --yes backs up, then undoes exactly one migration, keeping every earlier record; re-applying restores it', async () => {
    const before = await counts();
    const r = await cmd('rollback:one', { yes: true });
    expect(r.code).toBe(0);
    expect(r.lines.find((l) => l.startsWith('Rolled back:'))).toBe(`Rolled back: ${LAST}`);
    const s = await migrationStatus(db);
    expect(s.pending).toEqual([LAST]);
    expect(s.applied).toHaveLength(FILES.length - 1);
    expect(await counts()).toEqual(before);
    // the backup is a complete, readable database with the data and every migration still applied
    const file = r.lines.find((l) => l.startsWith('Backup: ')).slice(8);
    const copy = new Database(file, { readonly: true });
    expect(copy.prepare('select count(*) n from knex_migrations').get().n).toBe(FILES.length);
    expect(copy.prepare('select email from contacts').get().email).toBe('test.person@example.test');
    copy.close();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    // and forward again
    await cmd('latest');
    expect((await migrationStatus(db)).pending).toEqual([]);
    expect(await counts()).toEqual(before);
  });

  it('three single steps back and forward keep every record (the M8 migrations)', async () => {
    const before = await counts();
    for (let i = 0; i < 3; i++) expect((await cmd('rollback:one', { yes: true })).code).toBe(0);
    expect((await migrationStatus(db)).pending).toEqual(FILES.slice(-3));
    expect(await counts()).toEqual(before);
    await cmd('latest');
    expect(await counts()).toEqual(before);
    expect((await db.raw('PRAGMA foreign_key_check')).length).toBe(0);
  });

  it('rollback:batch (and the original rollback) warn when the batch is every migration; nothing changes without --yes', async () => {
    for (const c of ['rollback:batch', 'rollback']) {
      const r = await cmd(c);
      expect(r.code).toBe(1);
      expect(r.lines).toContain('That is EVERY migration: all tables and all data would be deleted.');
      expect(r.lines.filter((l) => l.startsWith('  [batch'))).toHaveLength(FILES.length);
    }
    expect((await migrationStatus(db)).applied).toHaveLength(FILES.length);
  });

  it('rollback:batch undoes only the last batch when there are several', async () => {
    await db.migrate.down();
    await db.migrate.latest(); // the newest migration is now batch 2 on its own
    const plan = await rollbackPlan(db, 'batch');
    expect(plan).toEqual([expect.objectContaining({ name: LAST, batch: 2 })]);
    const r = await cmd('rollback:batch', { yes: true });
    expect(r.lines).not.toContain('That is EVERY migration: all tables and all data would be deleted.');
    expect((await migrationStatus(db)).pending).toEqual([LAST]);
  });

  it('NODE_ENV=production refuses every rollback unless --allow-production, even with --yes', async () => {
    for (const c of ['rollback:one', 'rollback:batch', 'rollback']) {
      const r = await cmd(c, { yes: true }, { production: true });
      expect([c, r.code]).toEqual([c, 2]);
      expect(r.lines.at(-1)).toMatch(/^Refused: NODE_ENV=production/);
    }
    expect((await migrationStatus(db)).applied).toHaveLength(FILES.length);
    const ok = await cmd('rollback:one', { yes: true, allowProduction: true }, { production: true });
    expect(ok.code).toBe(0);
  });

  it('a failed backup stops the rollback before anything changes', async () => {
    const blocker = path.join(dir, 'not-a-dir');
    fs.writeFileSync(blocker, 'x');
    const r = await runMigrationCommand(db, 'rollback:one', { flags: { yes: true }, backupDir: blocker });
    expect(r.code).toBe(3);
    expect(r.lines.at(-1)).toMatch(/^Refused: the backup failed/);
    expect((await migrationStatus(db)).applied).toHaveLength(FILES.length);
  });

  it('an online backup is consistent while the database is being written', async () => {
    const writes = (async () => {
      for (let i = 0; i < 200; i++) await db('companies').insert({ name: `W${i}`, normalized_name: `w${i}` });
    })();
    const file = await backupDatabase(db, { dir: path.join(dir, 'b') });
    await writes;
    const copy = new Database(file, { readonly: true });
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(copy.prepare('select count(*) n from knex_migrations').get().n).toBe(FILES.length);
    copy.close();
  });

  it('an unknown command does nothing', async () => {
    expect((await cmd('rollback:all')).code).toBe(64);
    expect((await migrationStatus(db)).applied).toHaveLength(FILES.length);
  });
});

describe('R1.1 recovery', () => {
  it('a migration that fails part-way undoes its whole run: nothing half-applied, the lock is free, all still pending', async () => {
    const migDir = path.join(dir, 'migrations');
    fs.mkdirSync(migDir);
    const bad = '29991231000099_broken.js';
    fs.writeFileSync(path.join(migDir, bad), "export async function up(knex) { await knex.schema.createTable('half_done', (t) => t.increments()); await knex('half_done').insert({}); throw new Error('boom'); }\nexport async function down() {}\n");
    await db.destroy();
    db = open(path.join(dir, 'app.db'), { migrations: { directory: [path.join(SERVER, 'src/db/migrations'), migDir], loadExtensions: ['.js'] } });
    await expect(db.migrate.latest()).rejects.toThrow(/boom/);
    expect(await db.schema.hasTable('half_done')).toBe(false);
    const s = await migrationStatus(db);
    expect(s.locked).toBe(false);
    // Knex runs the whole batch in one transaction: the run is all or nothing, so the database is as it was
    expect(s.applied).toEqual([]);
    expect(s.pending).toEqual([...FILES, bad]);
    expect(await db.schema.hasTable('contacts')).toBe(false);
  });

  it('a lock left by a crashed run is reported by status and freed by unlock, changing no table', async () => {
    await db.migrate.latest();
    await seed();
    await db('knex_migrations_lock').update({ is_locked: 1 });
    expect((await cmd('status')).lines.at(-1)).toMatch(/^LOCKED/);
    await expect(db.migrate.latest()).rejects.toThrow(/locked/i);
    const before = await counts();
    expect((await cmd('unlock')).code).toBe(0);
    expect((await migrationStatus(db)).locked).toBe(false);
    expect(await counts()).toEqual(before);
  });
});

describe('R1.1 command line', () => {
  const cli = (args) =>
    run(process.execPath, ['src/db/migrate.js', ...args], { cwd: SERVER, env: { ...process.env, DATABASE_FILE: path.join(dir, 'cli.db'), NODE_ENV: 'development', LOG_LEVEL: 'silent' } }).then(
      (r) => ({ code: 0, ...r }),
      (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr })
    );

  it('exit codes: 0 for latest and status, 1 for a rollback without --yes, 0 with it; the original commands still work', async () => {
    expect((await cli(['latest'])).code).toBe(0);
    const st = await cli(['status']);
    expect([st.code, st.stdout]).toEqual([0, expect.stringContaining(`Applied: ${FILES.length} migration(s)`)]);
    const pre = await cli(['rollback']);
    expect(pre.code).toBe(1);
    expect(pre.stderr).toContain('That is EVERY migration');
    const one = await cli(['rollback:one', '--yes']);
    expect(one.code).toBe(0);
    expect(one.stdout).toContain(`Rolled back: ${LAST}`);
    expect((await cli([])).stdout).toContain(LAST); // no argument = latest, as before
  }, 60_000);
});
