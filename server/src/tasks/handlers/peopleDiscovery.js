import { z } from 'zod';
import { createPeopleRunService, PEOPLE_TASK } from '../../services/discovery/peopleRunService.js';

/**
 * discover_people (M7.2): finds people for one job from public sources (job posting, search results, team pages,
 * blogs, GitHub, public professional emails) and links them to the job, up to 25 discovered contacts per job in total.
 *
 * Manual only: queued by POST /api/jobs/:id/people/runs, never scheduled (no `recurring`) and not queueable from
 * POST /api/tasks (manual: false). Never calls an AI, Hunter or Tomba, never sends email, never starts outreach.
 */
export function registerPeopleDiscoveryTasks(registry, { service = createPeopleRunService() } = {}) {
  registry.register({
    type: PEOPLE_TASK,
    description: 'Finds people for a job from public sources and links them to the job (at most 25 discovered contacts per job). Never sends anything.',
    maxAttempts: 2,
    timeoutMs: 20 * 60_000,
    retryOnInterrupt: true, // idempotent: people merge into the same contacts; the cap is counted from the database
    manual: false,
    payload: z.object({ run_id: z.number().int().positive() }).strict(),
    handler: (payload, { signal, task }) => service.runTask(payload, { signal, taskId: task?.id ?? null }),
  });
  return registry;
}
