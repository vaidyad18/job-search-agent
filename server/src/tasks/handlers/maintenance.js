import { z } from 'zod';
import { getDb } from '../../db/connection.js';
import { aiHealth } from '../../ai/index.js';
import { taskRepository } from '../../repositories/taskRepository.js';

/**
 * Safe, non-destructive maintenance tasks. None of them sends anything, calls Gmail, or changes the user's records.
 */
export const TASK_HISTORY_RETENTION_DAYS = 14;

export function registerMaintenanceTasks(registry, { db } = {}) {
  registry.register({
    type: 'ai_health_check',
    description: 'Checks that the AI provider (Ollama by default) is reachable and the model is installed. No prompt is sent.',
    maxAttempts: 2,
    timeoutMs: 30_000,
    manual: true,
    recurring: { everyMs: 30 * 60_000, initialDelayMs: 30_000 },
    handler: async (_payload, { log }) => {
      const h = await aiHealth();
      const result = { provider: h.provider, model: h.model, reachable: h.reachable, model_available: h.model_available, error: h.error ? String(h.error).slice(0, 300) : null };
      if (!h.reachable || !h.model_available) log.warn({ provider: h.provider, reachable: h.reachable, model_available: h.model_available }, 'AI provider not ready');
      return result; // an unreachable provider is a finding, not a task failure (no pointless retries)
    },
  });

  registry.register({
    type: 'cleanup_oauth_states',
    description: 'Deletes expired, unused Gmail sign-in states (10-minute links that were never completed).',
    maxAttempts: 3,
    timeoutMs: 30_000,
    manual: true,
    recurring: { everyMs: 6 * 60 * 60_000, initialDelayMs: 5 * 60_000 },
    handler: async (_payload, { now }) => {
      const cutoff = now().toISOString().replace('T', ' ').slice(0, 19); // same format as oauth_states.expires_at
      const deleted = await (db || getDb())('oauth_states').where('expires_at', '<', cutoff).del();
      return { deleted };
    },
  });

  registry.register({
    type: 'cleanup_task_history',
    description: `Deletes finished background tasks older than ${TASK_HISTORY_RETENTION_DAYS} days (pending and running tasks are never touched).`,
    maxAttempts: 3,
    timeoutMs: 60_000,
    manual: true,
    payload: z.object({ older_than_days: z.number().int().min(1).max(365).optional() }).strict(),
    recurring: { everyMs: 24 * 60 * 60_000, initialDelayMs: 10 * 60_000 },
    handler: async ({ older_than_days = TASK_HISTORY_RETENTION_DAYS }, { now }) => {
      const before = new Date(now().getTime() - older_than_days * 86_400_000);
      const deleted = await taskRepository.pruneFinished(before, db);
      return { deleted, older_than_days };
    },
  });
  return registry;
}
