/**
 * R1.3 data handling for the cloud backend: persistent DATA_DIR, private permissions, restarts, background-task recovery
 * after a stop (container restart, redeploy or reboot), AI turned off (AI_PROVIDER=none), the 4 MB resume limit and the deployment configuration files.
 * Everything runs on temporary folders with synthetic records; no real data, network, Gmail or AI call.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import knexFactory from 'knex';
import Database from 'better-sqlite3';
import { api } from './helpers.js';
import { resolveDataPaths } from '../src/config/env.js';
import { preparePrivateDataDir } from '../src/config/dataDir.js';
import { buildKnexConfig } from '../src/db/knexfile.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { taskRepository } from '../src/repositories/taskRepository.js';
import { createNoneProvider, AI_DISABLED_MESSAGE } from '../src/ai/providers/none.js';
import { __setAiProvidersForTest, aiHealth, generateText } from '../src/ai/index.js';
import { RESUME_MAX_BYTES } from '../src/routes/profile.js';
import crypto from 'node:crypto';
import { encrypt, decrypt } from '../src/utils/crypto.js';
import { backupDatabase, checkDatabase, migrationStatus, runMigrationCommand } from '../src/db/migrationCommands.js';
import { env } from '../src/config/env.js';

const SERVER = path.resolve(import.meta.dirname, '..');
const REPO = path.resolve(SERVER, '..');
let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-cloud-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);

describe('R1.3 data directory', () => {
  it('without DATA_DIR the local paths are unchanged', () => {
    expect(resolveDataPaths({ serverRoot: '/srv/app/server' })).toEqual({ dataDir: null, databasePath: '/srv/app/server/data/app.db', uploadPath: '/srv/app/server/data/uploads' });
    expect(resolveDataPaths({ serverRoot: '/s', databaseFile: 'other/x.db', uploadDir: '/abs/up' })).toEqual({ dataDir: null, databasePath: '/s/other/x.db', uploadPath: '/abs/up' });
    expect(resolveDataPaths({ serverRoot: '/s', databaseFile: ':memory:' }).databasePath).toBe(':memory:');
  });

  it('with DATA_DIR the database, uploads (and so sessions and backups next to the database) live inside it', () => {
    expect(resolveDataPaths({ serverRoot: '/s', dataDir: '/data' })).toEqual({ dataDir: '/data', databasePath: '/data/app.db', uploadPath: '/data/uploads' });
    expect(resolveDataPaths({ serverRoot: '/s', dataDir: '/data', databaseFile: 'db/main.db', uploadDir: 'files' })).toEqual({ dataDir: '/data', databasePath: '/data/db/main.db', uploadPath: '/data/files' });
    expect(resolveDataPaths({ serverRoot: '/s', dataDir: '/data', databaseFile: '/data/x.db' }).databasePath).toBe('/data/x.db');
  });

  it('with DATA_DIR a path outside it is refused, so nothing persistent lands on the temporary filesystem', () => {
    for (const bad of [{ databaseFile: '/tmp/app.db' }, { databaseFile: '../app.db' }, { uploadDir: '/app/uploads' }, { uploadDir: '.' }, { databaseFile: '/data-other/app.db' }]) {
      expect(() => resolveDataPaths({ serverRoot: '/s', dataDir: '/data', ...bad }), JSON.stringify(bad)).toThrow(/must be inside DATA_DIR/);
    }
  });

  it('prepares DATA_DIR and its upload folders as owner-only, keeping existing files; does nothing without DATA_DIR', () => {
    const data = path.join(tmp, 'data');
    fs.mkdirSync(path.join(data, 'uploads', 'resumes'), { recursive: true, mode: 0o755 });
    fs.chmodSync(data, 0o755);
    fs.writeFileSync(path.join(data, 'app.db'), 'existing');
    expect(preparePrivateDataDir({ dataPath: data, uploadPath: path.join(data, 'uploads') })).toEqual({ prepared: true });
    for (const d of [data, path.join(data, 'uploads'), path.join(data, 'uploads', 'resumes')]) expect(mode(d)).toBe('700');
    expect(fs.readFileSync(path.join(data, 'app.db'), 'utf8')).toBe('existing');
    expect(preparePrivateDataDir({ dataPath: null, uploadPath: path.join(tmp, 'x') })).toEqual({ prepared: false });
    expect(fs.existsSync(path.join(tmp, 'x'))).toBe(false);
  });

  it('a new database folder is created owner-only, in WAL mode', async () => {
    const file = path.join(tmp, 'fresh', 'app.db');
    const db = knexFactory(buildKnexConfig(file));
    expect((await db.raw('PRAGMA journal_mode'))[0].journal_mode).toBe('wal');
    await db.destroy();
    expect(mode(path.dirname(file))).toBe('700');
  });
});

/** Start the real server as a separate process on a DATA_DIR, the way the container does. */
async function startServer(dataDir) {
  const port = await new Promise((r) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER,
    env: { PATH: process.env.PATH, NODE_ENV: 'development', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, AI_PROVIDER: 'none', TASK_RUNNER: 'on', TASK_POLL_INTERVAL_MS: '500', LOG_LEVEL: 'info', CLIENT_ORIGIN: 'http://localhost:5173', BROWSER_RENDERING: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const write = { 'X-Requested-With': 'job-agent', Origin: 'http://localhost:5173' };
  return {
    base,
    write,
    logs: () => out,
    stop: () =>
      new Promise((r) => {
        child.once('exit', (code, signal) => r({ code, signal }));
        child.kill('SIGTERM');
      }),
  };
}

describe('R1.3 restart on a persistent DATA_DIR (real server process)', () => {
  it('records, the resume file and its contents survive a restart; the database stays intact; AI and email stay off', async () => {
    const data = path.join(tmp, 'volume');
    let s = await startServer(data);
    const resume = Buffer.from('Synthetic Person\nBackend engineer: Node.js, SQLite, Express.\n'.repeat(20));
    const form = new FormData();
    form.append('resume', new File([resume], 'resume.txt', { type: 'text/plain' }));
    const up = await fetch(`${s.base}/api/profile/resumes`, { method: 'POST', headers: s.write, body: form });
    expect(up.status).toBe(201);
    const { id } = await up.json();
    expect((await fetch(`${s.base}/api/profile/basics`, { method: 'PATCH', headers: { ...s.write, 'content-type': 'application/json' }, body: JSON.stringify({ full_name: 'Synthetic Person', headline: 'Backend engineer' }) })).status).toBe(200);
    expect(await (await fetch(`${s.base}/api/system/ai/health`)).json()).toMatchObject({ provider: 'none', reachable: false, configured: false });
    expect(await (await fetch(`${s.base}/api/gmail/status`)).json()).toMatchObject({ sending_enabled: false });
    const stopped = await s.stop();
    expect(stopped.code).toBe(0); // graceful shutdown
    expect(s.logs()).toMatch(/SIGTERM received, shutting down/);

    // everything is inside DATA_DIR, private
    expect(fs.readdirSync(data).sort()).toEqual(expect.arrayContaining(['app.db', 'uploads']));
    expect(mode(data)).toBe('700');
    const stored = fs.readdirSync(path.join(data, 'uploads', 'resumes'));
    expect(stored).toHaveLength(1);
    expect(mode(path.join(data, 'uploads', 'resumes', stored[0]))).toBe('600');

    s = await startServer(data);
    const list = await (await fetch(`${s.base}/api/profile/resumes`)).json();
    expect(list.map((r) => r.id)).toEqual([id]);
    expect(Buffer.from(await (await fetch(`${s.base}/api/profile/resumes/${id}/file`)).arrayBuffer()).equals(resume)).toBe(true);
    expect((await (await fetch(`${s.base}/api/profile`)).json()).basics).toMatchObject({ full_name: 'Synthetic Person' });
    expect((await s.stop()).code).toBe(0);

    const db = new Database(path.join(data, 'app.db'), { readonly: true });
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.prepare('select count(*) n from resume_files').get().n).toBe(1);
    db.close();
    // no Ollama probe, no outbound AI: the AI health task found the provider off without a network call
    expect(s.logs()).not.toMatch(/11434|ECONNREFUSED/);
  }, 60_000);
});

describe('R1.3 background tasks across a stop (container restart, redeploy or reboot)', () => {
  const silent = { info() {}, warn() {}, error() {}, child() { return silent; } };
  const T0 = new Date('2027-01-04T10:00:00.000Z');

  it('a task left running by a stopped process is recovered once by the next one, never run twice; unsafe types are not re-run', async () => {
    const file = path.join(tmp, 'tasks.db');
    let t = T0.getTime();
    const now = () => new Date(t);
    const runs = { safe: 0, unsafe: 0 };
    const register = (r) => {
      r.register({ type: 'safe_demo', retryOnInterrupt: true, maxAttempts: 3, handler: async () => (runs.safe++, {}) });
      r.register({ type: 'unsafe_demo', retryOnInterrupt: false, maxAttempts: 3, handler: async () => (runs.unsafe++, {}) });
    };
    const boot = async (workerId) => {
      const db = knexFactory(buildKnexConfig(file));
      await db.migrate.latest();
      const registry = createTaskRegistry();
      register(registry);
      return { db, runner: createTaskRunner({ registry, now, random: () => 0, logger: silent, workerId, db }) };
    };

    // process 1 claims both tasks, then the container is stopped without finishing them
    const p1 = await boot('process-1');
    const safe = (await p1.runner.queue.enqueue('safe_demo', {})).task;
    const unsafe = (await p1.runner.queue.enqueue('unsafe_demo', {})).task;
    await taskRepository.claimNext({ workerId: 'process-1', now: now(), leaseMs: 120_000 }, p1.db);
    await taskRepository.claimNext({ workerId: 'process-1', now: now(), leaseMs: 120_000 }, p1.db);
    await p1.db.destroy();

    // process 2 starts on the same volume after the lease has expired (cold start after sleep)
    t += 10 * 60_000;
    const p2 = await boot('process-2');
    await p2.runner.recoverExpired();
    expect((await taskRepository.findById(safe.id, p2.db)).status).toBe('pending');
    expect(await taskRepository.findById(unsafe.id, p2.db)).toMatchObject({ status: 'failed', last_error: expect.stringMatching(/not retried automatically/) });
    t += 60_000;
    for (let i = 0; i < 3; i++) await p2.runner.runOnce();
    expect(runs).toEqual({ safe: 1, unsafe: 0 });
    expect((await taskRepository.findById(safe.id, p2.db)).status).toBe('succeeded');

    // the stopped process can never write a result for the task it lost
    expect(await taskRepository.heartbeat({ id: safe.id, workerId: 'process-1', now: now(), leaseMs: 120_000 }, p2.db)).toBe(false);
    await p2.db.destroy();
  });
});

describe('R1.3 AI_PROVIDER=none', () => {
  afterEach(() => __setAiProvidersForTest({}));

  it('answers health without any network call and refuses generation with a clear message; no fallback by default', async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error('no network expected');
    };
    try {
      __setAiProvidersForTest({ primary: createNoneProvider(), fallback: null });
      expect(await aiHealth()).toMatchObject({ provider: 'none', configured: false, reachable: false, error: AI_DISABLED_MESSAGE, fallback: null });
      await expect(generateText({ purpose: 'test', system: 's', prompt: 'p' })).rejects.toMatchObject({ status: 503, code: 'AI_NOT_CONFIGURED', message: AI_DISABLED_MESSAGE });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('R1.3 resume upload limit (4 MB)', () => {
  afterEach(() => fs.rmSync(path.join(env.UPLOAD_PATH, 'resumes'), { recursive: true, force: true }));
  const txt = (n) => Buffer.alloc(n, 'Synthetic resume text line.\n');

  it('accepts below and exactly at 4 MB, refuses 1 byte over with 413 and stores nothing for it', async () => {
    expect(RESUME_MAX_BYTES).toBe(4 * 1024 * 1024);
    expect((await api.post('/api/profile/resumes').attach('resume', txt(1024), 'small.txt')).status).toBe(201);
    const at = await api.post('/api/profile/resumes').attach('resume', txt(RESUME_MAX_BYTES), 'exact.txt');
    expect(at.status).toBe(201);
    expect(at.body.size_bytes).toBe(RESUME_MAX_BYTES);
    const over = await api.post('/api/profile/resumes').attach('resume', txt(RESUME_MAX_BYTES + 1), 'over.txt');
    expect(over.status).toBe(413);
    expect(over.body.error).toEqual({ code: 'LIMIT_FILE_SIZE', message: 'File too large. Resumes can be up to 4 MB.' });
    expect((await api.get('/api/profile/resumes')).body).toHaveLength(2);
  });

  it('refuses other file types', async () => {
    for (const [buf, name] of [[Buffer.from('MZ\x90\x00binary'), 'resume.pdf'], [Buffer.from('\x89PNG\r\n\x1a\n....'), 'resume.png'], [Buffer.from('plain'), 'resume.exe']]) {
      const r = await api.post('/api/profile/resumes').attach('resume', buf, name);
      expect([name, r.status]).toEqual([name, 400]);
    }
  });
});

describe('R1.3 deployment configuration files', () => {
  it('vercel.json: client build output, the proxy function within Hobby limits, API rewrite before the SPA fallback', () => {
    const v = JSON.parse(fs.readFileSync(path.join(REPO, 'vercel.json'), 'utf8'));
    expect(v.outputDirectory).toBe('client/dist');
    expect(v.functions['api/proxy.js'].maxDuration).toBeLessThanOrEqual(60);
    expect(v.rewrites[0]).toEqual({ source: '/api/:path*', destination: '/api/proxy?__path=:path*' });
    expect(v.rewrites.at(-1)).toEqual({ source: '/(.*)', destination: '/index.html' });
    expect(JSON.stringify(v)).not.toMatch(/SECRET|API_ORIGIN|railway\.app/);
  });

  it('the browser bundle never reads the proxy secret or the API origin', () => {
    const files = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name))));
    walk(path.join(REPO, 'client', 'src'));
    const hits = files.filter((f) => /PROXY_SHARED_SECRET|API_ORIGIN|X-Proxy-Auth/i.test(fs.readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('Dockerfile: persistent DATA_DIR, AI off, sending not enabled, no secrets; .dockerignore keeps data and .env out', () => {
    const d = fs.readFileSync(path.join(REPO, 'Dockerfile'), 'utf8');
    expect(d).toMatch(/DATA_DIR=\/data/);
    expect(d).toMatch(/AI_PROVIDER=none/);
    expect(d).toMatch(/AI_FALLBACK=none/);
    expect(d).toMatch(/HOST=0\.0\.0\.0/);
    expect(d).not.toMatch(/EMAIL_SENDING|SECRET|PASSWORD|TOKEN_ENCRYPTION_KEY|OLLAMA_BASE_URL/);
    const ignore = fs.readFileSync(path.join(REPO, '.dockerignore'), 'utf8').split('\n');
    for (const p of ['.env', '.env.*', 'server/data', '**/node_modules', '.git']) expect(ignore).toContain(p);
    const entry = fs.readFileSync(path.join(REPO, 'deploy', 'docker-entrypoint.sh'), 'utf8');
    expect(entry).toMatch(/umask 077/);
    expect(entry).toMatch(/setpriv --reuid=node --regid=node --init-groups --no-new-privs/);
    expect(entry).not.toMatch(/\brm\b|\bmv\b/);
  });
});

describe('R1.3 moving an install to the cloud volume (synthetic data)', () => {
  it('backup → copy resumes → restore → check → migrate → tokens decrypt with the same key; the source is untouched', async () => {
    const KEY = crypto.randomBytes(32);
    const local = path.join(tmp, 'laptop', 'data');
    const volume = path.join(tmp, 'volume');
    // A local install one migration behind, with synthetic records, an encrypted synthetic token and a resume.
    const src = knexFactory(buildKnexConfig(path.join(local, 'app.db')));
    await src.migrate.latest();
    await src.migrate.down();
    const [c] = await src('companies').insert({ name: 'Synthetic Co', normalized_name: 'synthetic co' });
    await src('jobs').insert({ company_id: c, title: 'Backend Engineer' });
    await src('contacts').insert({ company_id: c, full_name: 'Test Person', normalized_name: 'test person', email: 'test.person@example.test' });
    await src('oauth_tokens').insert({ provider: 'google', account_email: 'synthetic@example.test', refresh_token_enc: encrypt('rt-synthetic-token', KEY), scopes: 'openid email' });
    fs.mkdirSync(path.join(local, 'uploads', 'resumes'), { recursive: true });
    fs.writeFileSync(path.join(local, 'uploads', 'resumes', 'r1.txt'), 'Synthetic resume');
    await src('resume_files').insert({ original_name: 'resume.txt', mime_type: 'text/plain', size_bytes: 16, stored_path: 'r1.txt', extracted_text: 'Synthetic resume' });
    const before = await checkDatabase(src, { uploadPath: path.join(local, 'uploads') });
    expect(before).toMatchObject({ ok: true, pending: 1, resumes: { records: 1, files: 1, missing: 0 } });

    // 2. online backup (the R1.3 db:backup command), 3. resumes copied next to it
    const out = await runMigrationCommand(src, 'backup', { flags: { out: path.join(tmp, 'transfer') }, now: new Date('2027-01-05T00:00:00Z') });
    expect(out.code).toBe(0);
    const backupFile = out.lines[0].slice('Backup: '.length);
    expect(mode(backupFile)).toBe('600');
    await src.destroy();
    const srcHash = crypto.createHash('sha256').update(fs.readFileSync(path.join(local, 'app.db'))).digest('hex');
    fs.cpSync(path.join(local, 'uploads'), path.join(tmp, 'transfer', 'uploads'), { recursive: true });

    // 6. restore into the volume (DATA_DIR layout: app.db, uploads/)
    preparePrivateDataDir({ dataPath: volume, uploadPath: path.join(volume, 'uploads') });
    fs.copyFileSync(backupFile, path.join(volume, 'app.db'));
    fs.cpSync(path.join(tmp, 'transfer', 'uploads'), path.join(volume, 'uploads'), { recursive: true });

    // 7–8. integrity and counts match the source, before any migration
    const dst = knexFactory(buildKnexConfig(path.join(volume, 'app.db')));
    const restored = await checkDatabase(dst, { uploadPath: path.join(volume, 'uploads') });
    expect(restored).toMatchObject({ ok: true, integrity: 'ok', foreign_key_problems: 0, pending: 1, counts: before.counts, resumes: before.resumes });
    // a resume file missing from the copy is reported, not ignored
    fs.renameSync(path.join(volume, 'uploads', 'resumes', 'r1.txt'), path.join(tmp, 'aside.txt'));
    expect((await checkDatabase(dst, { uploadPath: path.join(volume, 'uploads') })).resumes).toEqual({ records: 1, files: 0, missing: 1 });
    fs.renameSync(path.join(tmp, 'aside.txt'), path.join(volume, 'uploads', 'resumes', 'r1.txt'));

    // 9. pending migrations apply (as on server start); records unchanged
    await dst.migrate.latest();
    expect((await migrationStatus(dst)).pending).toEqual([]);
    // the pending migration (reply tracking) adds email_replies; every existing table keeps its count
    expect(before.counts.email_replies).toBe(null);
    expect((await checkDatabase(dst, { uploadPath: path.join(volume, 'uploads') })).counts).toEqual({ ...before.counts, email_replies: 0 });

    // 10. the token decrypts only with the same TOKEN_ENCRYPTION_KEY
    const row = await dst('oauth_tokens').first();
    expect(decrypt(row.refresh_token_enc, KEY)).toBe('rt-synthetic-token');
    expect(() => decrypt(row.refresh_token_enc, crypto.randomBytes(32))).toThrow();
    await dst.destroy();

    // the local install was not changed by any of this
    expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(local, 'app.db'))).digest('hex')).toBe(srcHash);
    expect(fs.readdirSync(path.join(local, 'uploads', 'resumes'))).toEqual(['r1.txt']);
  });

  it('check output carries counts only, never record contents', async () => {
    const db = knexFactory(buildKnexConfig(path.join(tmp, 'x.db')));
    await db.migrate.latest();
    const [c] = await db('companies').insert({ name: 'Synthetic Co', normalized_name: 'synthetic co' });
    await db('contacts').insert({ company_id: c, full_name: 'Private Name', normalized_name: 'private name', email: 'private@example.test' });
    const r = await runMigrationCommand(db, 'check', { uploadPath: path.join(tmp, 'uploads') });
    expect(r.code).toBe(0);
    expect(r.lines.join('\n')).not.toMatch(/Private|private@|Synthetic Co/);
    expect(r.lines.join('\n')).toMatch(/contacts=1/);
    await db.destroy();
  });
});
