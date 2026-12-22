import { createTaskRegistry } from './registry.js';
import { createTaskQueue, createTaskRunner } from './runner.js';
import { registerMaintenanceTasks } from './handlers/maintenance.js';
import { registerJobDiscoveryTasks } from './handlers/jobDiscovery.js';
import { registerPeopleDiscoveryTasks } from './handlers/peopleDiscovery.js';
import { env } from '../config/env.js';

/**
 * The app's task registry, queue and runner. Features register their task types here (see registry.js).
 * The runner is started by src/index.js (never in tests, never by createApp) and stopped on shutdown.
 */
export const taskRegistry = registerPeopleDiscoveryTasks(registerJobDiscoveryTasks(registerMaintenanceTasks(createTaskRegistry())));
export const taskQueue = createTaskQueue({ registry: taskRegistry });

let runner = null;
export function getTaskRunner() {
  if (!runner) runner = createTaskRunner({ registry: taskRegistry, pollIntervalMs: env.TASK_POLL_INTERVAL_MS });
  return runner;
}
/** Runner status for the API, without creating a runner when none was started (e.g. tests, TASK_RUNNER=off). */
export const taskRunnerStatus = () => (runner ? runner.status() : { running: false, worker_id: null, poll_interval_ms: env.TASK_POLL_INTERVAL_MS, last_tick_at: null, current_task_id: null });
export { PermanentTaskError } from './registry.js';
