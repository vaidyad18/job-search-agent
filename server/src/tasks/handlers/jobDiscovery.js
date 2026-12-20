import { z } from 'zod';
import { createJobDiscoveryService, DISCOVER_TASK } from '../../services/jobDiscovery/jobDiscoveryService.js';

export const DISCOVERY_CHECK_EVERY_MS = 60 * 60_000;

/**
 * discover_jobs: reads the public job boards the user follows (Greenhouse, Lever, Ashby) and adds matching postings to
 * the Job Feed as "new". The hourly occurrence only checks sources that are due (Settings → interval) and does nothing
 * while scheduled discovery is off. Manual runs are queued by the discovery API (never from POST /api/tasks).
 * Reads public data only: it never sends email, never starts outreach or follow-ups, never changes a job's feed state.
 */
export function registerJobDiscoveryTasks(registry, { service = createJobDiscoveryService() } = {}) {
  registry.register({
    type: DISCOVER_TASK,
    description: 'Checks the job boards you follow (Greenhouse, Lever, Ashby) for new postings that match your preferences and adds them to the Job Feed. Never sends anything.',
    maxAttempts: 1, // per-board failures are recorded on the source; the next scheduled check is the retry
    timeoutMs: 30 * 60_000,
    retryOnInterrupt: true, // idempotent: seen postings are skipped, jobs are never duplicated
    manual: false,
    payload: z.object({ source_id: z.number().int().positive().optional(), trigger: z.enum(['scheduled', 'manual', 'retry']).optional() }).strict(),
    recurring: { everyMs: DISCOVERY_CHECK_EVERY_MS, initialDelayMs: 2 * 60_000 },
    handler: (payload, { signal, task }) => service.runTask(payload, { signal, taskId: task?.id ?? null }),
  });
  return registry;
}
