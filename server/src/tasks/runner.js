import crypto from 'node:crypto';
import os from 'node:os';
import { taskRepository } from '../repositories/taskRepository.js';
import { logger as baseLogger } from '../config/logger.js';
import { badRequest } from '../utils/errors.js';

/**
 * In-process background task runner (one task at a time: one laptop, one local model).
 *
 * Loop: recover expired leases → keep recurring tasks scheduled → claim the next due task → run it → repeat; when
 * nothing is due, wait `pollIntervalMs`. It never runs inside an HTTP request and never throws out of the loop: a
 * failing or crashing handler only fails its own attempt.
 *
 * Duplicate execution: a task is claimed with one atomic UPDATE (see taskRepository.claimNext) and carries a lease that
 * the runner renews while the handler works. All outcomes are written only if this worker still holds the lease.
 *
 * Restart recovery: a task whose lease expired (worker crashed, process killed, laptop slept past the lease) is put
 * back in the queue if its type is safe to repeat (retryOnInterrupt) and attempts remain; otherwise it is marked failed
 * with a clear error. It is never silently re-run beyond max_attempts.
 *
 * Retries: exponential backoff (30 s, 60 s, 120 s, … capped at 30 min, +0–20 % jitter), bounded by max_attempts
 * (≤ 10). PermanentTaskError, an invalid payload or an unknown type fail at once.
 */
export const DEFAULTS = Object.freeze({
  pollIntervalMs: 5_000,
  leaseMs: 2 * 60_000,
  backoffBaseMs: 30_000,
  backoffMaxMs: 30 * 60_000,
  maxPayloadBytes: 16 * 1024,
  maxResultBytes: 4 * 1024,
  maxErrorChars: 1_000,
  recurringCheckMs: 60_000,
});

export function backoffDelay(attempt, { baseMs = DEFAULTS.backoffBaseMs, maxMs = DEFAULTS.backoffMaxMs, random = Math.random } = {}) {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(exp * (1 + 0.2 * random()));
}

const errorText = (err, max = DEFAULTS.maxErrorChars) => String(err?.message || err || 'Unknown error').slice(0, max);

/** Queue API (used by routes and by features that schedule work). Validates type and payload up front. */
export function createTaskQueue({ registry, now = () => new Date(), db } = {}) {
  return {
    async enqueue(type, payload = {}, { runAt, delayMs, dedupeKey = null, maxAttempts } = {}) {
      const def = registry.get(type);
      if (!def) throw badRequest(`Unknown task type "${type}"`, { code: 'TASK_TYPE_UNKNOWN' });
      const parsed = def.payload.safeParse(payload ?? {});
      if (!parsed.success) throw badRequest('Invalid task payload', { code: 'TASK_PAYLOAD_INVALID', details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
      if (Buffer.byteLength(JSON.stringify(parsed.data)) > DEFAULTS.maxPayloadBytes) throw badRequest('Task payload too large', { code: 'TASK_PAYLOAD_TOO_LARGE' });
      const t = now();
      const when = runAt ? new Date(runAt) : new Date(t.getTime() + Math.max(0, delayMs || 0));
      if (Number.isNaN(when.getTime())) throw badRequest('Invalid run time', { code: 'TASK_RUN_AT_INVALID' });
      const attempts = Math.min(def.maxAttempts, maxAttempts ?? def.maxAttempts);
      return taskRepository.insert({ type, payload: parsed.data, runAt: when, maxAttempts: attempts, dedupeKey, now: t }, db);
    },
  };
}

export function createTaskRunner({
  registry,
  db,
  now = () => new Date(),
  random = Math.random,
  logger = baseLogger.child({ component: 'tasks' }),
  workerId = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`,
  pollIntervalMs = DEFAULTS.pollIntervalMs,
  leaseMs = DEFAULTS.leaseMs,
  backoffBaseMs = DEFAULTS.backoffBaseMs,
  backoffMaxMs = DEFAULTS.backoffMaxMs,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const queue = createTaskQueue({ registry, now, db });
  const state = { running: false, stopping: false, current: null, timer: null, lastTickAt: null, lastRecurringCheck: 0, loop: null };

  const retryAtFor = (attempt) => new Date(now().getTime() + backoffDelay(attempt, { baseMs: backoffBaseMs, maxMs: backoffMaxMs, random }));

  /** Expired leases → back to pending (if safe and attempts remain) or failed. */
  async function recoverExpired() {
    const expired = await taskRepository.expiredLeases(now(), db);
    for (const task of expired) {
      const def = registry.get(task.type);
      const canRetry = def?.retryOnInterrupt !== false && task.attempts < task.max_attempts;
      const error = canRetry ? 'Interrupted: the worker stopped before finishing (lease expired); queued again' : 'Interrupted: the worker stopped before finishing (lease expired); not retried automatically';
      if (await taskRepository.recover(task, { now: now(), retryAt: canRetry ? retryAtFor(task.attempts) : null, error }, db)) {
        logger.warn({ taskId: task.id, type: task.type, attempt: task.attempts, requeued: canRetry }, 'Recovered interrupted task');
      }
    }
    return expired.length;
  }

  /** Keep one pending occurrence of each recurring type. After downtime, an overdue occurrence runs once (catch-up). */
  async function ensureRecurring() {
    for (const def of registry.list()) {
      if (!def.recurring) continue;
      const key = `recurring:${def.type}`;
      if (await taskRepository.activeForKey(key, db)) continue;
      const last = await taskRepository.lastFinished(def.type, db);
      const t = now().getTime();
      const due = last?.completed_at ? new Date(last.completed_at).getTime() + def.recurring.everyMs : t + def.recurring.initialDelayMs;
      await queue.enqueue(def.type, {}, { runAt: new Date(Math.max(t, due)), dedupeKey: key });
    }
  }

  async function execute({ task, runId }) {
    const def = registry.get(task.type);
    const startedAt = task.started_at;
    const log = logger.child({ taskId: task.id, type: task.type, attempt: task.attempts });
    const fail = async (err, { permanent = false } = {}) => {
      const msg = errorText(err);
      const retryAt = !permanent && task.attempts < task.max_attempts ? retryAtFor(task.attempts) : null;
      await taskRepository.finishRun(runId, { status: 'failed', error: msg, now: now(), startedAt }, db);
      const held = await taskRepository.markFailed({ id: task.id, workerId, now: now(), error: msg, retryAt }, db);
      if (!held) log.warn('Lease lost before the failure could be recorded');
      else if (retryAt) log.warn({ retryAt: retryAt.toISOString(), err: msg }, 'Task attempt failed; will retry');
      else log.error({ err: msg, permanent }, 'Task failed');
      return retryAt ? 'retrying' : 'failed';
    };

    if (!def) return fail(new Error(`Unknown task type "${task.type}"`), { permanent: true });
    const parsed = def.payload.safeParse(task.payload);
    if (!parsed.success) return fail(new Error('Invalid task payload'), { permanent: true });

    const controller = new AbortController();
    state.current = { task, runId, controller, startedAt };
    let heartbeat = null;
    let timeout = null;
    log.info('Task started');
    try {
      heartbeat = setInterval(() => {
        taskRepository.heartbeat({ id: task.id, workerId, now: now(), leaseMs }, db).then(
          (ok) => !ok && controller.abort(new Error('Lease lost')),
          (err) => log.warn({ err: errorText(err) }, 'Heartbeat failed')
        );
      }, Math.max(1_000, Math.floor(leaseMs / 3)));
      heartbeat.unref?.();
      const timedOut = new Promise((_, reject) => {
        timeout = setTimeout(() => {
          const err = new Error(`Timed out after ${Math.round(def.timeoutMs / 1000)} s`);
          controller.abort(err);
          reject(err);
        }, def.timeoutMs);
        timeout.unref?.();
      });
      const result = await Promise.race([Promise.resolve().then(() => def.handler(parsed.data, { signal: controller.signal, task, now, log })), timedOut]);
      let stored = result ?? null;
      if (stored !== null && Buffer.byteLength(JSON.stringify(stored)) > DEFAULTS.maxResultBytes) stored = { truncated: true };
      await taskRepository.finishRun(runId, { status: 'succeeded', now: now(), startedAt }, db);
      if (!(await taskRepository.markSucceeded({ id: task.id, workerId, now: now(), result: stored }, db))) {
        log.warn('Lease lost before success could be recorded');
        return 'lost';
      }
      log.info({ ms: now().getTime() - new Date(startedAt).getTime() }, 'Task succeeded');
      return 'succeeded';
    } catch (err) {
      return fail(err, { permanent: !!err?.permanent });
    } finally {
      clearInterval(heartbeat);
      clearTimeout(timeout);
      state.current = null;
    }
  }

  /** One pass: recover, keep recurring tasks scheduled, then run at most one due task. Returns what happened. */
  async function runOnce() {
    state.lastTickAt = now();
    await recoverExpired();
    if (now().getTime() - state.lastRecurringCheck >= DEFAULTS.recurringCheckMs) {
      state.lastRecurringCheck = now().getTime();
      await ensureRecurring();
    }
    if (state.stopping) return { ran: false };
    const claimed = await taskRepository.claimNext({ workerId, now: now(), leaseMs }, db);
    if (!claimed) return { ran: false };
    const outcome = await execute(claimed);
    return { ran: true, taskId: claimed.task.id, outcome };
  }

  async function loop() {
    if (!state.running || state.stopping) return;
    let ran = false;
    try {
      ran = (await runOnce()).ran;
    } catch (err) {
      logger.error({ err: errorText(err) }, 'Task runner tick failed');
    }
    if (!state.running || state.stopping) return;
    state.timer = setTimer(() => {
      state.loop = loop();
    }, ran ? 0 : pollIntervalMs);
    state.timer?.unref?.();
  }

  return {
    workerId,
    queue,
    runOnce,
    recoverExpired,
    ensureRecurring,
    start() {
      if (state.running) return;
      state.running = true;
      state.stopping = false;
      logger.info({ workerId, pollIntervalMs }, 'Task runner started');
      state.loop = loop();
    },
    /**
     * Graceful stop: no new tasks are claimed; the current one gets `graceMs` to finish. If it doesn't, it is aborted
     * and released (requeued if safe and attempts remain), so the next start doesn't have to wait for the lease.
     */
    async stop({ graceMs = 10_000 } = {}) {
      if (!state.running) return;
      state.stopping = true;
      clearTimer(state.timer);
      // Wait for the tick in progress (and any task it has claimed or is claiming) for at most graceMs: shutdown is
      // never held up longer than that, even if a claim was in flight when stop() was called.
      let graceTimer;
      const finished = await Promise.race([
        (state.loop ?? Promise.resolve()).then(() => true, () => true),
        new Promise((r) => {
          graceTimer = setTimeout(() => r(false), graceMs);
          graceTimer.unref?.();
        }),
      ]);
      clearTimeout(graceTimer);
      if (!finished && state.current) {
        const { task, controller } = state.current;
        controller.abort(new Error('Shutting down'));
        const def = registry.get(task.type);
        const canRetry = def?.retryOnInterrupt !== false && task.attempts < task.max_attempts;
        await taskRepository.release({ id: task.id, workerId, now: now(), retryAt: canRetry ? now() : null, error: canRetry ? 'Interrupted by shutdown; queued again' : 'Interrupted by shutdown; not retried automatically' }, db);
        logger.warn({ taskId: task.id, type: task.type, requeued: canRetry }, 'Task interrupted by shutdown');
      }
      state.running = false;
      logger.info('Task runner stopped');
    },
    status() {
      return {
        running: state.running && !state.stopping,
        worker_id: workerId,
        poll_interval_ms: pollIntervalMs,
        last_tick_at: state.lastTickAt ? state.lastTickAt.toISOString() : null,
        current_task_id: state.current?.task.id ?? null,
      };
    },
  };
}
