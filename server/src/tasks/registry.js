import { z } from 'zod';

/**
 * Task type registry. A feature adds background work by registering a type:
 *
 *   registry.register({
 *     type: 'poll_job_sources',            // [a-z0-9_]+
 *     handler: async (payload, ctx) => {…}, // ctx: { signal, task, now(), log }; return a small JSON summary
 *     payload: z.object({…}),               // validated before every attempt (invalid → fails without retrying)
 *     maxAttempts: 3,                       // 1–10; bounded, never infinite
 *     timeoutMs: 120_000,                   // the attempt is aborted (ctx.signal) and counts as a failure
 *     retryOnInterrupt: true,               // safe to run again if a worker died mid-run? (idempotent handlers only)
 *     manual: false,                        // may be queued from the API (POST /api/tasks)?
 *     recurring: { everyMs, initialDelayMs } // optional: kept scheduled by the runner
 *   });
 *
 * Handlers must be idempotent or say retryOnInterrupt: false. Throw PermanentTaskError for errors that a retry can't
 * fix. Handlers must never send email or messages: sending stays a user action (sendTrackedEmail + approval).
 */
export const MAX_ATTEMPTS_LIMIT = 10;
const TYPE_RE = /^[a-z0-9_]{2,60}$/;

export class PermanentTaskError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PermanentTaskError';
    this.permanent = true;
  }
}

export function createTaskRegistry() {
  const types = new Map();
  return {
    register(def) {
      if (!TYPE_RE.test(def?.type || '')) throw new Error(`Invalid task type "${def?.type}"`);
      if (types.has(def.type)) throw new Error(`Task type "${def.type}" is already registered`);
      if (typeof def.handler !== 'function') throw new Error(`Task type "${def.type}" needs a handler`);
      const maxAttempts = def.maxAttempts ?? 3;
      if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS_LIMIT) throw new Error(`maxAttempts for "${def.type}" must be 1–${MAX_ATTEMPTS_LIMIT}`);
      if (def.recurring && !(def.recurring.everyMs >= 60_000)) throw new Error(`Recurring task "${def.type}" must run at most once a minute`);
      types.set(def.type, Object.freeze({
        type: def.type,
        description: def.description || '',
        handler: def.handler,
        payload: def.payload || z.object({}).strict(),
        maxAttempts,
        timeoutMs: def.timeoutMs ?? 5 * 60_000,
        retryOnInterrupt: def.retryOnInterrupt ?? true,
        manual: !!def.manual,
        recurring: def.recurring ? Object.freeze({ everyMs: def.recurring.everyMs, initialDelayMs: def.recurring.initialDelayMs ?? 60_000 }) : null,
      }));
      return this;
    },
    get: (type) => types.get(type) || null,
    list: () => [...types.values()],
  };
}
