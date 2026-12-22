import { taskQueue, taskRunnerStatus } from '../../tasks/index.js';
import { taskRepository } from '../../repositories/taskRepository.js';
import { jobSourceRepository } from '../../repositories/jobSourceRepository.js';
import { jobDiscoveryService, DISCOVER_TASK } from './jobDiscoveryService.js';
import { conflict } from '../../utils/errors.js';

export const RECENT_DAYS = 7;
const keyFor = (sourceId) => (sourceId ? `discover:source:${sourceId}` : 'discover:all');

/**
 * Manual discovery goes through the background task runner (the same single worker as the schedule), so a manual run
 * and a scheduled run never execute at the same time. One queued request per source (and one "run all") at a time.
 */
export const discoveryControl = {
  async enqueue({ sourceId = null, trigger = 'manual' } = {}) {
    if (sourceId) {
      const s = await jobDiscoveryService.getSource(sourceId);
      if (!s.enabled && trigger !== 'retry') throw conflict('This source is turned off. Turn it on to run it.', { code: 'SOURCE_DISABLED' });
    } else if (!(await jobSourceRepository.listEnabled()).length) {
      throw conflict('Add or turn on a job board first.', { code: 'NO_ACTIVE_SOURCES' });
    }
    const payload = sourceId ? { source_id: sourceId, trigger } : { trigger };
    const { task, deduplicated } = await taskQueue.enqueue(DISCOVER_TASK, payload, { dedupeKey: keyFor(sourceId) });
    const runner = taskRunnerStatus();
    return { task_id: task.id, status: task.status, deduplicated, runner_running: runner.running };
  },

  /** Retry a source whose latest run failed (or was interrupted). */
  async retry(sourceId) {
    await jobDiscoveryService.getSource(sourceId);
    const last = await jobSourceRepository.latestRun(sourceId);
    if (!last || !['failed', 'interrupted'].includes(last.status)) throw conflict('Only a source whose last run failed can be retried.', { code: 'NOT_RETRYABLE' });
    return this.enqueue({ sourceId, trigger: 'retry' });
  },

  async status(now = new Date()) {
    const [sources, prefs, counts, recurring, queuedAll, recentRuns] = await Promise.all([
      jobSourceRepository.list(),
      jobDiscoveryService.preferences.get(),
      jobSourceRepository.counts({ since: new Date(now.getTime() - RECENT_DAYS * 86_400_000).toISOString() }),
      taskRepository.activeForKey(`recurring:${DISCOVER_TASK}`),
      taskRepository.activeForKey(keyFor(null)),
      jobSourceRepository.recentRuns({ limit: 1 }),
    ]);
    const active = sources.filter((s) => s.enabled);
    const failed = active.filter((s) => s.consecutive_failures > 0);
    const queuedSources = [];
    for (const s of sources) if (await taskRepository.activeForKey(keyFor(s.id))) queuedSources.push(s.id);
    const runner = taskRunnerStatus();
    return {
      sources: sources.length,
      active_sources: active.length,
      failed_sources: failed.length,
      total_discovered: counts.total,
      new_recently: counts.recent,
      recent_days: RECENT_DAYS,
      last_run: recentRuns[0] || null,
      scheduled_enabled: prefs.scheduled_enabled,
      interval_hours: prefs.interval_hours,
      next_check_at: prefs.scheduled_enabled && recurring?.status === 'pending' ? recurring.run_at : null,
      runner_running: runner.running,
      queued: { all: queuedAll ? queuedAll.status : null, source_ids: queuedSources },
      health: !sources.length ? 'no_sources' : !active.length ? 'paused' : failed.length === active.length ? 'failing' : failed.length ? 'degraded' : 'ok',
    };
  },
};
