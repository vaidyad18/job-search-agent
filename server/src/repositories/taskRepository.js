import { getDb } from '../db/connection.js';

/**
 * Storage for background tasks. Every state change that a worker makes is guarded by `status = 'running' AND
 * locked_by = <worker>`, so a worker that lost its lease (e.g. it was paused, then recovered by another) can never
 * overwrite the outcome of the task's next attempt.
 */
export const ACTIVE_STATUSES = ['pending', 'running'];
export const FINISHED_STATUSES = ['succeeded', 'failed', 'cancelled'];
const iso = (d) => new Date(d).toISOString();

export function parseTask(row) {
  if (!row) return row;
  const json = (v, fallback) => {
    if (v == null) return fallback;
    try {
      return JSON.parse(v);
    } catch {
      return fallback;
    }
  };
  const { locked_by: _locked, ...rest } = row;
  return { ...rest, payload: json(row.payload, {}), result: json(row.result, null), worker_id: row.locked_by || null };
}

export const taskRepository = {
  /**
   * Insert a task. With a dedupe key, at most one pending/running task per key exists (partial unique index); a
   * duplicate returns the existing active task with `deduplicated: true`.
   */
  async insert({ type, payload = {}, runAt, maxAttempts, dedupeKey = null, now }, db = getDb()) {
    const t = iso(now);
    const row = { type, payload: JSON.stringify(payload), status: 'pending', run_at: iso(runAt ?? now), max_attempts: maxAttempts, dedupe_key: dedupeKey, created_at: t, updated_at: t };
    try {
      const [id] = await db('tasks').insert(row);
      return { task: await this.findById(id, db), deduplicated: false };
    } catch (err) {
      if (dedupeKey && String(err.code || '').startsWith('SQLITE_CONSTRAINT')) {
        const existing = await db('tasks').where({ dedupe_key: dedupeKey }).whereIn('status', ACTIVE_STATUSES).first();
        if (existing) return { task: parseTask(existing), deduplicated: true };
      }
      throw err;
    }
  },

  findById: async (id, db = getDb()) => parseTask(await db('tasks').where({ id }).first()),

  /**
   * Atomically claim the next due pending task for `workerId`: one UPDATE … WHERE status = 'pending' … RETURNING, so
   * two workers (even in two processes sharing the database file) can never both get the same task. The statement
   * commits on its own (no transaction held open across awaits, so HTTP requests are never blocked behind it); the
   * attempt's history row is written right after. Returns { task, runId } or null.
   */
  async claimNext({ workerId, now, leaseMs }, db = getDb()) {
    const t = iso(now);
    const rows = await db.raw(
      `UPDATE tasks
          SET status = 'running', locked_by = ?, lease_expires_at = ?, started_at = ?, updated_at = ?, attempts = attempts + 1
        WHERE id = (SELECT id FROM tasks WHERE status = 'pending' AND run_at <= ? ORDER BY run_at, id LIMIT 1)
          AND status = 'pending'
      RETURNING *`,
      [workerId, iso(now.getTime() + leaseMs), t, t, t]
    );
    const row = rows[0];
    if (!row) return null;
    const [runId] = await db('task_runs').insert({ task_id: row.id, attempt: row.attempts, worker_id: workerId, status: 'running', started_at: t });
    return { task: parseTask(row), runId };
  },

  /** Extend the lease while a handler is still working. Returns false if the lease was lost. */
  async heartbeat({ id, workerId, now, leaseMs }, db = getDb()) {
    const n = await db('tasks').where({ id, status: 'running', locked_by: workerId }).update({ lease_expires_at: iso(now.getTime() + leaseMs), updated_at: iso(now) });
    return n === 1;
  },

  async finishRun(runId, { status, error = null, now, startedAt }, db = getDb()) {
    await db('task_runs')
      .where({ id: runId, status: 'running' })
      .update({ status, error, finished_at: iso(now), duration_ms: Math.max(0, now.getTime() - new Date(startedAt).getTime()) });
  },

  /** Mark success. Returns false if this worker no longer holds the task. */
  async markSucceeded({ id, workerId, now, result }, db = getDb()) {
    const n = await db('tasks')
      .where({ id, status: 'running', locked_by: workerId })
      .update({ status: 'succeeded', result: result === undefined ? null : JSON.stringify(result), last_error: null, locked_by: null, lease_expires_at: null, completed_at: iso(now), updated_at: iso(now) });
    return n === 1;
  },

  /** Failed attempt: back to pending at `retryAt`, or finally failed when retryAt is null. */
  async markFailed({ id, workerId, now, error, retryAt }, db = getDb()) {
    const patch = retryAt
      ? { status: 'pending', run_at: iso(retryAt), last_error: error, locked_by: null, lease_expires_at: null, updated_at: iso(now) }
      : { status: 'failed', last_error: error, locked_by: null, lease_expires_at: null, completed_at: iso(now), updated_at: iso(now) };
    const n = await db('tasks').where({ id, status: 'running', locked_by: workerId }).update(patch);
    return n === 1;
  },

  /** Running tasks whose lease has expired (their worker crashed, was killed, or the laptop slept). */
  expiredLeases: async (now, db = getDb()) => (await db('tasks').where({ status: 'running' }).where('lease_expires_at', '<', iso(now))).map(parseTask),

  /**
   * Recover one expired task, guarded on the lease still being expired and held by the same worker (so a heartbeat
   * that raced in wins). Closes its open history rows as "interrupted".
   */
  async recover(task, { now, retryAt, error }, db = getDb()) {
    return db.transaction(async (trx) => {
      const patch = retryAt
        ? { status: 'pending', run_at: iso(retryAt), last_error: error, locked_by: null, lease_expires_at: null, updated_at: iso(now) }
        : { status: 'failed', last_error: error, locked_by: null, lease_expires_at: null, completed_at: iso(now), updated_at: iso(now) };
      const q = trx('tasks').where({ id: task.id, status: 'running' }).where('lease_expires_at', '<', iso(now));
      const n = await (task.worker_id ? q.where({ locked_by: task.worker_id }) : q).update(patch);
      if (n !== 1) return false;
      await trx('task_runs').where({ task_id: task.id, status: 'running' }).update({ status: 'interrupted', error, finished_at: iso(now) });
      return true;
    });
  },

  /** Release a task this worker is giving up on (graceful shutdown timed out). */
  async release({ id, workerId, now, retryAt, error }, db = getDb()) {
    return db.transaction(async (trx) => {
      const patch = retryAt
        ? { status: 'pending', run_at: iso(retryAt), last_error: error, locked_by: null, lease_expires_at: null, updated_at: iso(now) }
        : { status: 'failed', last_error: error, locked_by: null, lease_expires_at: null, completed_at: iso(now), updated_at: iso(now) };
      const n = await trx('tasks').where({ id, status: 'running', locked_by: workerId }).update(patch);
      if (n === 1) await trx('task_runs').where({ task_id: id, status: 'running' }).update({ status: 'interrupted', error, finished_at: iso(now) });
      return n === 1;
    });
  },

  async cancel(id, now, db = getDb()) {
    const n = await db('tasks').where({ id, status: 'pending' }).update({ status: 'cancelled', completed_at: iso(now), updated_at: iso(now) });
    return n === 1;
  },

  /** Put a failed or cancelled task back in the queue with a fresh attempt budget. */
  async requeue(id, now, db = getDb()) {
    const n = await db('tasks')
      .where({ id })
      .whereIn('status', ['failed', 'cancelled'])
      .update({ status: 'pending', attempts: 0, run_at: iso(now), last_error: null, completed_at: null, updated_at: iso(now) });
    return n === 1;
  },

  async list({ status, type, limit = 50, offset = 0 } = {}, db = getDb()) {
    const q = db('tasks').orderBy('id', 'desc').limit(limit).offset(offset);
    if (status) q.whereIn('status', [].concat(status));
    if (type) q.where({ type });
    return (await q).map(parseTask);
  },

  runs: (taskId, db = getDb()) => db('task_runs').where({ task_id: taskId }).orderBy('id', 'asc'),

  async countsByStatus(db = getDb()) {
    const rows = await db('tasks').select('status').count({ n: '*' }).groupBy('status');
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  },

  activeForKey: async (dedupeKey, db = getDb()) => parseTask(await db('tasks').where({ dedupe_key: dedupeKey }).whereIn('status', ACTIVE_STATUSES).first()),

  /** Most recent finished task of a type (for recurring schedules and the summary). */
  lastFinished: async (type, db = getDb()) => parseTask(await db('tasks').where({ type }).whereIn('status', ['succeeded', 'failed']).orderBy('completed_at', 'desc').orderBy('id', 'desc').first()),

  /** Delete finished tasks (and, by cascade, their runs) completed before `before`. */
  pruneFinished: (before, db = getDb()) => db('tasks').whereIn('status', FINISHED_STATUSES).where('completed_at', '<', iso(before)).del(),
};
