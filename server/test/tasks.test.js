import { describe, it, expect, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import knexFactory from 'knex';
import request from 'supertest';
import { z } from 'zod';
import { buildKnexConfig } from '../src/db/knexfile.js';
import { getDb } from '../src/db/connection.js';
import { taskRepository } from '../src/repositories/taskRepository.js';
import { createTaskRegistry, PermanentTaskError } from '../src/tasks/registry.js';
import { createTaskRunner, createTaskQueue, backoffDelay } from '../src/tasks/runner.js';
import { registerMaintenanceTasks } from '../src/tasks/handlers/maintenance.js';
import { taskRegistry, taskRunnerStatus } from '../src/tasks/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { createApp } from '../src/app.js';
import { api } from './helpers.js';
import { TEST_AUTH } from './authHelpers.js';

const silent = { info() {}, warn() {}, error() {}, child() { return silent; } };
const T0 = new Date('2026-12-19T10:00:00.000Z');

/** A fake clock: tasks see `clock.now()`; tests move it with `clock.advance(ms)`. */
function fakeClock(start = T0) {
  let t = start.getTime();
  return { now: () => new Date(t), advance: (ms) => (t += ms), set: (d) => (t = new Date(d).getTime()) };
}

function setup({ register = () => {}, clock = fakeClock(), db, ...opts } = {}) {
  const registry = createTaskRegistry();
  register(registry);
  const runner = createTaskRunner({ registry, now: clock.now, random: () => 0, logger: silent, workerId: opts.workerId || 'worker-a', db, ...opts });
  return { registry, runner, clock, queue: runner.queue };
}
const okType = (registry, handler = async () => ({ ok: true }), extra = {}) => registry.register({ type: 'demo', handler, ...extra });
const runsOf = (id) => taskRepository.runs(id);

describe('registry', () => {
  it('validates task type definitions', () => {
    const r = createTaskRegistry();
    expect(() => r.register({ type: 'Bad Type', handler: () => {} })).toThrow(/Invalid task type/);
    expect(() => r.register({ type: 'x_y' })).toThrow(/handler/);
    expect(() => r.register({ type: 'x_y', handler: () => {}, maxAttempts: 0 })).toThrow(/maxAttempts/);
    expect(() => r.register({ type: 'x_y', handler: () => {}, maxAttempts: 11 })).toThrow(/maxAttempts/); // no unbounded retries
    expect(() => r.register({ type: 'x_y', handler: () => {}, recurring: { everyMs: 1000 } })).toThrow(/once a minute/);
    r.register({ type: 'x_y', handler: () => {} });
    expect(() => r.register({ type: 'x_y', handler: () => {} })).toThrow(/already registered/);
    expect(r.get('x_y')).toMatchObject({ maxAttempts: 3, retryOnInterrupt: true, manual: false, recurring: null });
  });

  it('the app registers only safe types (maintenance + job and people discovery), none of which can send email', () => {
    expect(taskRegistry.list().map((d) => d.type).sort()).toEqual(['ai_health_check', 'cleanup_oauth_states', 'cleanup_task_history', 'discover_jobs', 'discover_people']);
    for (const d of taskRegistry.list()) expect(d.handler.toString()).not.toMatch(/send|gmail|outreach/i);
  });
});

describe('queue: creation and scheduling', () => {
  it('creates immediate and delayed tasks with all bookkeeping fields', async () => {
    const { queue, registry } = setup({ register: (r) => okType(r, undefined, { payload: z.object({ n: z.number() }) }) });
    const { task: now } = await queue.enqueue('demo', { n: 1 });
    expect(now).toMatchObject({ type: 'demo', payload: { n: 1 }, status: 'pending', run_at: T0.toISOString(), attempts: 0, max_attempts: 3, last_error: null, started_at: null, completed_at: null, created_at: T0.toISOString() });
    const { task: later } = await queue.enqueue('demo', { n: 2 }, { delayMs: 60_000 });
    expect(later.run_at).toBe('2026-12-19T10:01:00.000Z');
    const { task: at } = await queue.enqueue('demo', { n: 3 }, { runAt: '2026-12-20T00:00:00Z' });
    expect(at.run_at).toBe('2026-12-20T00:00:00.000Z');
    expect(registry.get('demo')).toBeTruthy();
  });

  it('rejects unknown types, invalid or oversized payloads, and never raises max_attempts above the type limit', async () => {
    const { queue } = setup({ register: (r) => okType(r, undefined, { payload: z.object({ s: z.string() }), maxAttempts: 4 }) });
    await expect(queue.enqueue('nope', {})).rejects.toMatchObject({ code: 'TASK_TYPE_UNKNOWN' });
    await expect(queue.enqueue('demo', { s: 1 })).rejects.toMatchObject({ code: 'TASK_PAYLOAD_INVALID' });
    await expect(queue.enqueue('demo', { s: 'x'.repeat(20_000) })).rejects.toMatchObject({ code: 'TASK_PAYLOAD_TOO_LARGE' });
    expect((await queue.enqueue('demo', { s: 'a' }, { maxAttempts: 99 })).task.max_attempts).toBe(4);
    expect((await queue.enqueue('demo', { s: 'a' }, { maxAttempts: 1 })).task.max_attempts).toBe(1);
  });

  it('dedupe keys allow one active task per key, and a new one once it has finished', async () => {
    const { queue, runner } = setup({ register: (r) => okType(r) });
    const a = await queue.enqueue('demo', {}, { dedupeKey: 'k' });
    const b = await queue.enqueue('demo', {}, { dedupeKey: 'k' });
    expect(b).toMatchObject({ deduplicated: true, task: { id: a.task.id } });
    await runner.runOnce();
    const c = await queue.enqueue('demo', {}, { dedupeKey: 'k' });
    expect(c.deduplicated).toBe(false);
    expect(c.task.id).not.toBe(a.task.id);
  });
});

describe('runner: claiming and execution', () => {
  it('runs due tasks only, oldest first, and records success and history', async () => {
    const seen = [];
    const { queue, runner, clock } = setup({ register: (r) => okType(r, async (p, ctx) => (seen.push(p.n), { n: p.n, at: ctx.now().toISOString() }), { payload: z.object({ n: z.number() }) }) });
    await queue.enqueue('demo', { n: 2 }, { delayMs: 1_000 });
    const { task: first } = await queue.enqueue('demo', { n: 1 });
    await queue.enqueue('demo', { n: 3 }, { delayMs: 60_000 });
    expect(await runner.runOnce()).toMatchObject({ ran: true, taskId: first.id, outcome: 'succeeded' });
    expect(await runner.runOnce()).toEqual({ ran: false }); // n=2 not due yet
    clock.advance(1_000);
    await runner.runOnce();
    expect(await runner.runOnce()).toEqual({ ran: false });
    expect(seen).toEqual([1, 2]);
    const done = await taskRepository.findById(first.id);
    expect(done).toMatchObject({ status: 'succeeded', attempts: 1, result: { n: 1, at: T0.toISOString() }, started_at: T0.toISOString(), completed_at: T0.toISOString(), worker_id: null, lease_expires_at: null });
    expect(await runsOf(first.id)).toMatchObject([{ attempt: 1, status: 'succeeded', worker_id: 'worker-a', error: null }]);
  });

  it('retries with exponential backoff, then stops at max_attempts (no infinite loop)', async () => {
    let calls = 0;
    const { queue, runner, clock } = setup({ register: (r) => okType(r, async () => { calls++; throw new Error(`boom ${calls}`); }) });
    const { task } = await queue.enqueue('demo');
    expect((await runner.runOnce()).outcome).toBe('retrying');
    let t = await taskRepository.findById(task.id);
    expect(t).toMatchObject({ status: 'pending', attempts: 1, last_error: 'boom 1', run_at: new Date(T0.getTime() + 30_000).toISOString() });
    clock.advance(29_999);
    expect((await runner.runOnce()).ran).toBe(false); // not before the backoff
    clock.advance(1);
    expect((await runner.runOnce()).outcome).toBe('retrying');
    t = await taskRepository.findById(task.id);
    expect(t.run_at).toBe(new Date(clock.now().getTime() + 60_000).toISOString()); // doubled
    clock.advance(60_000);
    expect((await runner.runOnce()).outcome).toBe('failed');
    t = await taskRepository.findById(task.id);
    expect(t).toMatchObject({ status: 'failed', attempts: 3, last_error: 'boom 3' });
    expect(t.completed_at).toBeTruthy();
    clock.advance(24 * 3_600_000);
    expect((await runner.runOnce()).ran).toBe(false);
    expect(calls).toBe(3);
    expect((await runsOf(task.id)).map((r) => [r.attempt, r.status, r.error])).toEqual([[1, 'failed', 'boom 1'], [2, 'failed', 'boom 2'], [3, 'failed', 'boom 3']]);
  });

  it('backoff is exponential, jittered by at most 20 %, and capped', () => {
    expect([1, 2, 3, 4].map((a) => backoffDelay(a, { random: () => 0 }))).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(backoffDelay(1, { random: () => 1 })).toBe(36_000);
    expect(backoffDelay(50, { random: () => 0 })).toBe(30 * 60_000);
  });

  it('permanent errors, invalid stored payloads and unknown types fail at once', async () => {
    const { queue, runner, registry } = setup({ register: (r) => okType(r, async () => { throw new PermanentTaskError('cannot work'); }, { payload: z.object({ n: z.number() }) }) });
    const { task } = await queue.enqueue('demo', { n: 1 });
    expect((await runner.runOnce()).outcome).toBe('failed');
    expect(await taskRepository.findById(task.id)).toMatchObject({ status: 'failed', attempts: 1, last_error: 'cannot work' });
    // Rows written by an older version or by hand: still handled safely.
    const now = T0;
    const { task: badPayload } = await taskRepository.insert({ type: 'demo', payload: { n: 'x' }, maxAttempts: 3, now });
    const { task: unknown } = await taskRepository.insert({ type: 'removed_type', payload: {}, maxAttempts: 3, now });
    await runner.runOnce();
    await runner.runOnce();
    expect(await taskRepository.findById(badPayload.id)).toMatchObject({ status: 'failed', last_error: 'Invalid task payload' });
    expect(await taskRepository.findById(unknown.id)).toMatchObject({ status: 'failed', last_error: 'Unknown task type "removed_type"' });
    expect(registry.get('removed_type')).toBe(null);
  });

  it('a handler that hangs is timed out and its signal aborted', async () => {
    let signal;
    const { queue, runner } = setup({ register: (r) => okType(r, (_p, ctx) => { signal = ctx.signal; return new Promise(() => {}); }, { timeoutMs: 50, maxAttempts: 1 }) });
    const { task } = await queue.enqueue('demo');
    expect((await runner.runOnce()).outcome).toBe('failed');
    expect(signal.aborted).toBe(true);
    expect((await taskRepository.findById(task.id)).last_error).toMatch(/Timed out/);
  });

  it('a crashing handler (sync throw, rejection, non-Error) never escapes the runner', async () => {
    const handlers = [() => { throw new Error('sync'); }, async () => Promise.reject('just a string'), async () => { throw null; }];
    const { queue, runner } = setup({ register: (r) => handlers.forEach((h, i) => r.register({ type: `crash_${i}`, handler: h, maxAttempts: 1 })) });
    for (let i = 0; i < handlers.length; i++) await queue.enqueue(`crash_${i}`);
    for (let i = 0; i < handlers.length; i++) expect((await runner.runOnce()).outcome).toBe('failed');
    expect((await taskRepository.list({ status: 'failed' })).map((t) => t.last_error).sort()).toEqual(['Unknown error', 'just a string', 'sync']);
  });

  it('stores only a small result', async () => {
    const { queue, runner } = setup({ register: (r) => okType(r, async () => ({ big: 'x'.repeat(10_000) })) });
    const { task } = await queue.enqueue('demo');
    await runner.runOnce();
    expect((await taskRepository.findById(task.id)).result).toEqual({ truncated: true });
  });
});

describe('duplicate-execution prevention', () => {
  it('two workers claiming at the same time never get the same task (in-process)', async () => {
    const clock = fakeClock();
    const a = setup({ clock, register: (r) => okType(r), workerId: 'a' });
    for (let i = 0; i < 10; i++) await a.queue.enqueue('demo');
    const claims = await Promise.all(Array.from({ length: 20 }, (_, i) => taskRepository.claimNext({ workerId: i % 2 ? 'a' : 'b', now: clock.now(), leaseMs: 60_000 })));
    const ids = claims.filter(Boolean).map((c) => c.task.id);
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
  });

  it('two separate database connections on one file (like two processes) never claim the same task', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsa-tasks-'));
    const file = path.join(dir, 'tasks.db');
    const db1 = knexFactory(buildKnexConfig(file));
    const db2 = knexFactory(buildKnexConfig(file));
    try {
      await db1.migrate.latest();
      for (let i = 0; i < 30; i++) await taskRepository.insert({ type: 'demo', payload: {}, maxAttempts: 3, now: T0 }, db1);
      const claimLoop = async (db, workerId) => {
        const got = [];
        for (;;) {
          const c = await taskRepository.claimNext({ workerId, now: T0, leaseMs: 60_000 }, db);
          if (!c) return got;
          got.push(c.task.id);
        }
      };
      const [x, y] = await Promise.all([claimLoop(db1, 'p1'), claimLoop(db2, 'p2')]);
      expect(x.length + y.length).toBe(30);
      expect(new Set([...x, ...y]).size).toBe(30);
      expect(await db1('task_runs').count({ n: '*' }).first()).toEqual({ n: 30 });
    } finally {
      await db1.destroy();
      await db2.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a worker that lost its lease cannot overwrite the next attempt', async () => {
    const clock = fakeClock();
    const a = setup({ clock, register: (r) => okType(r), workerId: 'a', leaseMs: 60_000 });
    const { task } = await a.queue.enqueue('demo');
    const claimedByA = await taskRepository.claimNext({ workerId: 'a', now: clock.now(), leaseMs: 60_000 });
    clock.advance(60_001); // A is "paused" past its lease
    const b = setup({ clock, register: (r) => okType(r), workerId: 'b' });
    await b.runner.recoverExpired();
    clock.advance(60_000);
    expect((await b.runner.runOnce()).outcome).toBe('succeeded');
    // A wakes up and tries to report: refused.
    expect(await taskRepository.markFailed({ id: task.id, workerId: 'a', now: clock.now(), error: 'late', retryAt: null })).toBe(false);
    expect(await taskRepository.markSucceeded({ id: task.id, workerId: 'a', now: clock.now(), result: {} })).toBe(false);
    expect(await taskRepository.heartbeat({ id: task.id, workerId: 'a', now: clock.now(), leaseMs: 60_000 })).toBe(false);
    expect(await taskRepository.findById(task.id)).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect((await runsOf(task.id)).map((r) => [r.worker_id, r.status])).toEqual([['a', 'interrupted'], ['b', 'succeeded']]);
    expect(claimedByA.task.id).toBe(task.id);
  });

  it('the heartbeat extends the lease of the worker that holds it', async () => {
    const clock = fakeClock();
    const { queue } = setup({ clock, register: (r) => okType(r) });
    const { task } = await queue.enqueue('demo');
    await taskRepository.claimNext({ workerId: 'a', now: clock.now(), leaseMs: 60_000 });
    clock.advance(50_000);
    expect(await taskRepository.heartbeat({ id: task.id, workerId: 'a', now: clock.now(), leaseMs: 60_000 })).toBe(true);
    clock.advance(50_000); // past the original lease, within the renewed one
    expect(await taskRepository.expiredLeases(clock.now())).toEqual([]);
  });
});

describe('recovery after an unexpected restart', () => {
  /** Simulate a crash: a task is claimed by a worker that then disappears. */
  async function crashWhileRunning({ register, clock = fakeClock(), maxAttempts } = {}) {
    const old = setup({ clock, register, workerId: 'old-process' });
    const { task } = await old.queue.enqueue('demo', {}, { maxAttempts });
    await taskRepository.claimNext({ workerId: 'old-process', now: clock.now(), leaseMs: 120_000 });
    return { task, clock };
  }

  it('leaves a running task alone while its lease is valid, then requeues it once the lease expires', async () => {
    let runs = 0;
    const register = (r) => okType(r, async () => (runs++, {}));
    const { task, clock } = await crashWhileRunning({ register });
    const fresh = setup({ clock, register, workerId: 'new-process' });
    clock.advance(60_000);
    expect((await fresh.runner.runOnce()).ran).toBe(false); // lease still valid: maybe the old worker is alive
    expect((await taskRepository.findById(task.id)).status).toBe('running');
    clock.advance(60_001);
    await fresh.runner.recoverExpired();
    const t = await taskRepository.findById(task.id);
    expect(t).toMatchObject({ status: 'pending', attempts: 1 });
    expect(t.last_error).toMatch(/Interrupted.*queued again/);
    clock.advance(30_000); // backoff after the interrupted attempt
    expect((await fresh.runner.runOnce()).outcome).toBe('succeeded');
    expect(runs).toBe(1);
    expect((await runsOf(task.id)).map((r) => r.status)).toEqual(['interrupted', 'succeeded']);
  });

  it('does not re-run task types that are not safe to repeat', async () => {
    const register = (r) => okType(r, async () => ({}), { retryOnInterrupt: false });
    const { task, clock } = await crashWhileRunning({ register });
    clock.advance(120_001);
    await setup({ clock, register, workerId: 'new' }).runner.recoverExpired();
    const t = await taskRepository.findById(task.id);
    expect(t.status).toBe('failed');
    expect(t.last_error).toMatch(/not retried automatically/);
  });

  it('does not exceed max_attempts through crashes', async () => {
    const register = (r) => okType(r);
    const { task, clock } = await crashWhileRunning({ register, maxAttempts: 1 });
    clock.advance(120_001);
    await setup({ clock, register, workerId: 'new' }).runner.recoverExpired();
    expect(await taskRepository.findById(task.id)).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('pending and delayed tasks survive a restart and run when due', async () => {
    const clock = fakeClock();
    const register = (r) => okType(r);
    const before = setup({ clock, register, workerId: 'before' });
    const { task } = await before.queue.enqueue('demo', {}, { delayMs: 3_600_000 });
    const after = setup({ clock, register, workerId: 'after' }); // "restart": a new runner, same database
    expect((await after.runner.runOnce()).ran).toBe(false);
    clock.advance(3_600_000);
    expect((await after.runner.runOnce()).taskId).toBe(task.id);
  });
});

describe('recurring tasks', () => {
  const register = (calls) => (r) => r.register({ type: 'tick', handler: async () => (calls.push(1), {}), recurring: { everyMs: 3_600_000, initialDelayMs: 60_000 } });

  it('keeps exactly one occurrence scheduled, runs it, then schedules the next', async () => {
    const calls = [];
    const { runner, clock } = setup({ register: register(calls) });
    await runner.ensureRecurring();
    await runner.ensureRecurring(); // idempotent
    const pending = await taskRepository.list({ type: 'tick' });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ status: 'pending', run_at: new Date(T0.getTime() + 60_000).toISOString(), dedupe_key: 'recurring:tick' });
    clock.advance(60_000);
    await runner.runOnce();
    expect(calls).toHaveLength(1);
    await runner.ensureRecurring();
    const next = (await taskRepository.list({ type: 'tick', status: 'pending' }))[0];
    expect(next.run_at).toBe(new Date(clock.now().getTime() + 3_600_000).toISOString());
  });

  it('after downtime, an overdue occurrence runs once (catch-up), not once per missed interval', async () => {
    const calls = [];
    const { runner, clock } = setup({ register: register(calls) });
    await runner.ensureRecurring();
    clock.advance(60_000);
    await runner.runOnce();
    clock.advance(10 * 3_600_000); // laptop off for 10 hours
    await runner.ensureRecurring();
    await runner.runOnce();
    expect(await runner.runOnce()).toMatchObject({ ran: false });
    expect(calls).toHaveLength(2);
  });
});

describe('start / graceful stop (real timers)', () => {
  it('the loop picks up work by itself and a failing task does not stop it', async () => {
    const done = [];
    const registry = createTaskRegistry()
      .register({ type: 'bad', handler: async () => { throw new Error('x'); }, maxAttempts: 1 })
      .register({ type: 'good', handler: async () => (done.push('good'), {}) });
    const runner = createTaskRunner({ registry, logger: silent, pollIntervalMs: 20 });
    await runner.queue.enqueue('bad');
    await runner.queue.enqueue('good');
    runner.start();
    for (let i = 0; i < 100 && !done.length; i++) await new Promise((r) => setTimeout(r, 10));
    await runner.stop();
    expect(done).toEqual(['good']);
    expect(runner.status().running).toBe(false);
  });

  it('stop waits for the current task to finish within the grace period', async () => {
    let release;
    const registry = createTaskRegistry().register({ type: 'slow', handler: () => new Promise((r) => (release = r)) });
    const runner = createTaskRunner({ registry, logger: silent, pollIntervalMs: 10 });
    const { task } = await runner.queue.enqueue('slow');
    runner.start();
    while (!release) await new Promise((r) => setTimeout(r, 5));
    const stopping = runner.stop({ graceMs: 2_000 });
    setTimeout(() => release({ ok: 1 }), 50);
    await stopping;
    expect((await taskRepository.findById(task.id)).status).toBe('succeeded');
  });

  it('a task still running after the grace period is aborted and requeued, not lost', async () => {
    let signal;
    const registry = createTaskRegistry().register({ type: 'stuck', handler: (_p, ctx) => ((signal = ctx.signal), new Promise(() => {})) });
    const runner = createTaskRunner({ registry, logger: silent, pollIntervalMs: 10 });
    const { task } = await runner.queue.enqueue('stuck');
    runner.start();
    while (!signal) await new Promise((r) => setTimeout(r, 5));
    await runner.stop({ graceMs: 50 });
    expect(signal.aborted).toBe(true);
    const t = await taskRepository.findById(task.id);
    expect(t).toMatchObject({ status: 'pending', attempts: 1, worker_id: null });
    expect(t.last_error).toMatch(/shutdown/);
    expect((await runsOf(task.id))[0].status).toBe('interrupted');
  });

  it('stop is bounded even when a claim is still in flight at shutdown', async () => {
    let signal;
    let letClaimFinish;
    const registry = createTaskRegistry().register({ type: 'stuck', handler: (_p, ctx) => ((signal = ctx.signal), new Promise(() => {})) });
    const runner = createTaskRunner({ registry, logger: silent, pollIntervalMs: 10 });
    const { task } = await runner.queue.enqueue('stuck');
    const realClaim = taskRepository.claimNext.bind(taskRepository);
    const claimStarted = new Promise((started) => {
      vi.spyOn(taskRepository, 'claimNext').mockImplementationOnce(async (...args) => {
        started();
        await new Promise((r) => (letClaimFinish = r));
        return realClaim(...args);
      });
    });
    try {
      runner.start();
      await claimStarted; // the tick is past its "stopping?" check and is claiming
      const t0 = Date.now();
      const stopping = runner.stop({ graceMs: 100 });
      letClaimFinish();
      await stopping;
      expect(Date.now() - t0).toBeLessThan(2_000); // not the task's 5-minute timeout
      expect(signal.aborted).toBe(true);
      expect(await taskRepository.findById(task.id)).toMatchObject({ status: 'pending', worker_id: null });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('the app never starts the runner', () => {
  it('creating the app and serving requests (as every test does) creates no runner', async () => {
    const app = createApp();
    expect((await request(app).get('/api/tasks/summary').set('X-Requested-With', 'job-agent')).status).toBe(200);
    expect(taskRunnerStatus()).toMatchObject({ running: false, worker_id: null });
  });
});

describe('maintenance task handlers', () => {
  const maint = (clock = fakeClock()) => setup({ clock, register: (r) => registerMaintenanceTasks(r) });

  it('ai_health_check reports provider readiness without sending a prompt', async () => {
    const { queue, runner } = maint();
    const before = getAiProvider().calls?.length ?? 0;
    const { task } = await queue.enqueue('ai_health_check');
    expect((await runner.runOnce()).outcome).toBe('succeeded');
    expect((await taskRepository.findById(task.id)).result).toMatchObject({ provider: 'mock', reachable: true });
    expect(getAiProvider().calls?.length ?? 0).toBe(before);
  });

  it('cleanup_oauth_states deletes only expired sign-in states', async () => {
    const clock = fakeClock();
    const { queue, runner } = maint(clock);
    const fmt = (ms) => new Date(T0.getTime() + ms).toISOString().replace('T', ' ').slice(0, 19);
    await getDb()('oauth_states').insert([{ state: 'old', code_verifier_enc: 'x', expires_at: fmt(-60_000) }, { state: 'live', code_verifier_enc: 'x', expires_at: fmt(60_000) }]);
    const { task } = await queue.enqueue('cleanup_oauth_states');
    await runner.runOnce();
    expect((await taskRepository.findById(task.id)).result).toEqual({ deleted: 1 });
    expect((await getDb()('oauth_states').select('state')).map((r) => r.state)).toEqual(['live']);
  });

  it('cleanup_task_history deletes old finished tasks only', async () => {
    const clock = fakeClock();
    const { queue, runner } = maint(clock);
    const r = createTaskRegistry().register({ type: 'demo', handler: async () => ({}) });
    const demo = createTaskRunner({ registry: r, now: clock.now, logger: silent, workerId: 'd' });
    const { task: old } = await demo.queue.enqueue('demo');
    await demo.runOnce();
    const { task: oldPending } = await demo.queue.enqueue('demo', {}, { delayMs: 40 * 86_400_000 });
    clock.advance(15 * 86_400_000);
    const { task: recent } = await demo.queue.enqueue('demo');
    await demo.runOnce();
    const { task: cleanup } = await queue.enqueue('cleanup_task_history');
    await runner.runOnce();
    expect((await taskRepository.findById(cleanup.id)).result).toEqual({ deleted: 1, older_than_days: 14 });
    expect(await taskRepository.findById(old.id)).toBeUndefined();
    expect(await runsOf(old.id)).toEqual([]); // history rows go with it
    expect(await taskRepository.findById(oldPending.id)).toBeTruthy();
    expect(await taskRepository.findById(recent.id)).toBeTruthy();
  });
});

describe('API /api/tasks', () => {
  it('lists types, queues manual tasks (deduplicated), and shows status with history', async () => {
    const types = await api.get('/api/tasks/types');
    expect(types.body.map((t) => t.type)).toContain('ai_health_check');
    const created = await api.post('/api/tasks').send({ type: 'ai_health_check' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ type: 'ai_health_check', status: 'pending', deduplicated: false });
    const again = await api.post('/api/tasks').send({ type: 'ai_health_check' });
    expect(again.body).toMatchObject({ id: created.body.id, deduplicated: true });
    const delayed = await api.post('/api/tasks').send({ type: 'cleanup_task_history', payload: { older_than_days: 30 }, delay_seconds: 600 });
    expect(delayed.status).toBe(201);
    expect(new Date(delayed.body.run_at).getTime()).toBeGreaterThan(Date.now() + 500_000);

    const list = await api.get('/api/tasks?status=pending');
    expect(list.body.map((t) => t.id).sort()).toEqual([created.body.id, delayed.body.id].sort());
    const one = await api.get(`/api/tasks/${created.body.id}`);
    expect(one.body).toMatchObject({ id: created.body.id, runs: [] });
    expect(one.body).not.toHaveProperty('locked_by');

    const summary = await api.get('/api/tasks/summary');
    expect(summary.body).toMatchObject({ counts: { pending: 2, running: 0, failed: 0 }, runner: { running: false } });
  });

  it('refuses unknown, non-manual or invalid requests', async () => {
    expect((await api.post('/api/tasks').send({ type: 'nope_type' })).body.error.code).toBe('TASK_TYPE_NOT_MANUAL');
    expect((await api.post('/api/tasks').send({ type: 'cleanup_task_history', payload: { older_than_days: 0 } })).body.error.code).toBe('TASK_PAYLOAD_INVALID');
    expect((await api.post('/api/tasks').send({ type: 'cleanup_task_history', payload: { extra: 1 } })).status).toBe(400);
    expect((await api.post('/api/tasks').send({ type: 'Bad Type!' })).status).toBe(400);
    expect((await api.get('/api/tasks/999')).status).toBe(404);
  });

  it('cancels pending tasks and retries failed ones with a fresh attempt budget', async () => {
    const created = await api.post('/api/tasks').send({ type: 'ai_health_check', delay_seconds: 60 });
    const cancelled = await api.post(`/api/tasks/${created.body.id}/cancel`);
    expect(cancelled.body.status).toBe('cancelled');
    expect((await api.post(`/api/tasks/${created.body.id}/cancel`)).status).toBe(409);
    const retried = await api.post(`/api/tasks/${created.body.id}/retry`);
    expect(retried.body).toMatchObject({ status: 'pending', attempts: 0, last_error: null });
    expect((await api.post(`/api/tasks/${created.body.id}/retry`)).status).toBe(409); // pending: nothing to retry
  });

  it('keeps CSRF and sign-in protection', async () => {
    const csrf = await api.raw().post('/api/tasks').send({ type: 'ai_health_check' });
    expect(csrf.body.error.code).toBe('CSRF_REJECTED');
    const protectedApp = createApp({ auth: TEST_AUTH, clientOrigin: 'http://localhost:5173' });
    for (const p of ['/api/tasks', '/api/tasks/summary', '/api/tasks/types', '/api/tasks/1']) expect((await request(protectedApp).get(p)).status).toBe(401);
    expect((await request(protectedApp).post('/api/tasks').set('X-Requested-With', 'job-agent').set('Origin', 'http://localhost:5173').send({ type: 'ai_health_check' })).status).toBe(401);
  });
});

afterAll(() => {});
