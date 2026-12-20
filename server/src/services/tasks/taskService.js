import { taskRepository } from '../../repositories/taskRepository.js';
import { taskQueue, taskRegistry, taskRunnerStatus } from '../../tasks/index.js';
import { conflict, notFound, AppError } from '../../utils/errors.js';

/** Inspection and manual control of background tasks (the runner does the work). */
export const taskService = {
  /** Registered task types (what can run, and which may be queued by hand). */
  types: () =>
    taskRegistry.list().map((d) => ({ type: d.type, description: d.description, manual: d.manual, max_attempts: d.maxAttempts, timeout_ms: d.timeoutMs, retry_on_interrupt: d.retryOnInterrupt, every_ms: d.recurring?.everyMs ?? null })),

  list: (q) => taskRepository.list(q),

  async get(id) {
    const task = await taskRepository.findById(id);
    if (!task) throw notFound('Task');
    return { ...task, runs: await taskRepository.runs(id) };
  },

  async summary() {
    const counts = await taskRepository.countsByStatus();
    const latestHealth = await taskRepository.lastFinished('ai_health_check');
    return {
      runner: taskRunnerStatus(),
      counts: { pending: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0, ...counts },
      last_ai_health_check: latestHealth ? { status: latestHealth.status, completed_at: latestHealth.completed_at, result: latestHealth.result, error: latestHealth.last_error } : null,
      types: this.types(),
    };
  },

  /** Queue a task by hand. Only types registered with manual: true. */
  async enqueue({ type, payload, delay_seconds, run_at }) {
    const def = taskRegistry.get(type);
    if (!def || !def.manual) throw new AppError(400, `Task type "${type}" cannot be queued manually`, { code: 'TASK_TYPE_NOT_MANUAL' });
    const { task, deduplicated } = await taskQueue.enqueue(type, payload ?? {}, { runAt: run_at, delayMs: (delay_seconds ?? 0) * 1000, dedupeKey: `manual:${type}` });
    return { ...task, deduplicated };
  },

  async cancel(id) {
    const task = await taskRepository.findById(id);
    if (!task) throw notFound('Task');
    if (!(await taskRepository.cancel(id, new Date()))) throw conflict(`Only pending tasks can be cancelled (this one is ${task.status})`, { code: 'TASK_NOT_CANCELLABLE' });
    return this.get(id);
  },

  async retry(id) {
    const task = await taskRepository.findById(id);
    if (!task) throw notFound('Task');
    if (!taskRegistry.get(task.type)) throw conflict(`Task type "${task.type}" is no longer registered`, { code: 'TASK_TYPE_UNKNOWN' });
    if (!(await taskRepository.requeue(id, new Date()))) throw conflict(`Only failed or cancelled tasks can be retried (this one is ${task.status})`, { code: 'TASK_NOT_RETRYABLE' });
    return this.get(id);
  },
};
