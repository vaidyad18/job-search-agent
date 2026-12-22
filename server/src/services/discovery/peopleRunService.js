import { getDb } from '../../db/connection.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';
import { runDiscoverySources, discoveryLinkCount, PEOPLE_DISCOVERY_CAP } from './runCore.js';
import { targetingService as defaultTargeting } from './targeting/targetingService.js';

/**
 * People-discovery runs (M7.2). A run is a row in people_search_runs:
 *  - background: queued by POST /api/jobs/:id/people/runs, executed by the discover_people task (M3 runner, which
 *    gives it a lease, crash recovery and attempt history in task_runs);
 *  - interactive: the compatibility endpoint POST /api/jobs/:id/discover, recorded here so the one-active-run rule
 *    covers it too.
 *
 * At most one active (queued/running) run per job, enforced by a partial unique index. A run that died without
 * finishing (its task is no longer running, or an interactive run stopped updating) is marked failed the next time
 * anyone looks, so it never blocks a new run.
 *
 * This module is reachable from the task handler: it must never import AI, Hunter/Tomba, Gmail, outreach or campaign
 * code (see the import-graph test). It never schedules anything.
 */
export const PEOPLE_TASK = 'discover_people';
export const ACTIVE_RUN_STATUSES = ['queued', 'running'];
export const INTERACTIVE_STALE_MS = 15 * 60_000;
const iso = (d) => new Date(d).toISOString();

const json = (v, fallback) => {
  if (v == null) return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};

export function runView(row) {
  if (!row) return row;
  const { targeting_snapshot, ...rest } = row;
  return { ...rest, cap_reached: !!row.cap_reached, options: json(row.options, {}), source_progress: json(row.source_progress, []), cancel_requested: !!row.cancel_requested_at, targeting: json(targeting_snapshot, null) };
}

const isUniqueViolation = (err) => String(err?.code || '').startsWith('SQLITE_CONSTRAINT');

export function createPeopleRunService({ now = () => new Date(), db: dbOverride, targeting = defaultTargeting } = {}) {
  const db = () => dbOverride || getDb();

  const service = {
    find: async (id) => runView(await db()('people_search_runs').where({ id }).first()),

    async get(id) {
      await service.reconcile({ runId: id });
      const run = await service.find(id);
      if (!run) throw notFound('Discovery run');
      return run;
    },

    async listForJob(jobId, { limit = 20 } = {}) {
      if (!(await jobRepository.findById(jobId))) throw notFound('Job');
      await service.reconcile({ jobId });
      const rows = await db()('people_search_runs').where({ job_id: jobId }).orderBy('id', 'desc').limit(limit);
      return { items: rows.map(runView), cap: { limit: PEOPLE_DISCOVERY_CAP, discovery_links: await discoveryLinkCount(jobId) } };
    },

    activeForJob: async (jobId) => runView(await db()('people_search_runs').where({ job_id: jobId }).whereIn('status', ACTIVE_RUN_STATUSES).first()),

    /**
     * Mark dead active runs failed: a background run whose task finished (failed, cancelled, or succeeded without the
     * run being closed), or is gone; an interactive run with no progress for INTERACTIVE_STALE_MS (the process stopped).
     */
    async reconcile({ jobId = null, runId = null } = {}) {
      const q = db()('people_search_runs as r').leftJoin('tasks as t', 't.id', 'r.task_id').whereIn('r.status', ACTIVE_RUN_STATUSES).select('r.*', 't.status as task_status', 't.last_error as task_error');
      if (jobId) q.where('r.job_id', jobId);
      if (runId) q.where('r.id', runId);
      const t = now();
      for (const r of await q) {
        let error = null;
        if (r.trigger === 'background') {
          if (!r.task_id) error = r.created_at < iso(t.getTime() - INTERACTIVE_STALE_MS) ? 'The background task for this run is missing' : null;
          else if (!r.task_status) error = 'The background task for this run is missing';
          else if (r.task_status === 'cancelled') {
            await service.close(r.id, { status: 'cancelled', error: null });
            continue;
          } else if (r.task_status === 'failed' || r.task_status === 'succeeded') error = r.task_error || 'Interrupted before it finished';
        } else if (r.updated_at < iso(t.getTime() - INTERACTIVE_STALE_MS)) error = 'Interrupted before it finished';
        if (error) {
          await service.close(r.id, { status: 'failed', error });
          logger.warn({ runId: r.id, jobId: r.job_id }, 'Marked an interrupted people-discovery run as failed');
        }
      }
    },

    /**
     * Create a run row with a snapshot of the job's effective targeting (M7.4): the run uses this copy, so editing the
     * targeting later only affects later runs. Throws 409 PEOPLE_RUN_ACTIVE if the job already has an active run.
     */
    async create(jobId, { trigger, options }) {
      if (!(await jobRepository.findById(jobId))) throw notFound('Job');
      await service.reconcile({ jobId });
      const snapshot = await targeting.snapshot(jobId);
      const t = iso(now());
      const status = trigger === 'interactive' ? 'running' : 'queued';
      try {
        const [id] = await db()('people_search_runs').insert({ job_id: jobId, trigger, status, options: JSON.stringify(options), targeting_snapshot: JSON.stringify(snapshot), created_at: t, updated_at: t, started_at: trigger === 'interactive' ? t : null });
        return service.find(id);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const active = await service.activeForJob(jobId);
        throw conflict('People discovery is already running for this job. Wait for it to finish or cancel it.', { code: 'PEOPLE_RUN_ACTIVE', details: { run_id: active?.id ?? null } });
      }
    },

    update: async (id, patch) => db()('people_search_runs').where({ id }).update({ ...patch, updated_at: iso(now()) }),

    /** Finish a run (only if it is still active, so a late writer never overwrites a cancellation or a reconcile). */
    async close(id, { status, error = null, extra = {} }) {
      const t = iso(now());
      return db()('people_search_runs').where({ id }).whereIn('status', ACTIVE_RUN_STATUSES).update({ ...extra, status, error, finished_at: t, updated_at: t });
    },

    /** Save the outcome of runDiscoverySources onto the run row. */
    outcomePatch: (out) => ({
      source_progress: JSON.stringify(out.results),
      contacts_created: out.totals.created,
      contacts_linked: out.totals.linked,
      skipped_rejected: out.totals.rejected,
      skipped_suppressed: out.totals.suppressed,
      skipped_cap: out.totals.capped,
      cap_reached: out.cap.reached,
    }),

    /**
     * The discover_people task handler. Idempotent (re-running merges into the same contacts and the cap is counted
     * from the database), so the runner may retry it after a crash. No AI extractor is passed in: background discovery
     * never calls an AI, and never calls Hunter/Tomba (that is a separate, deliberate per-contact action).
     */
    async runTask({ run_id }, { signal, taskId = null } = {}) {
      const run = await service.find(run_id);
      if (!run) return { run_id, status: 'missing' };
      if (!ACTIVE_RUN_STATUSES.includes(run.status)) return { run_id, status: run.status, skipped: true };
      if (run.cancel_requested_at) {
        await service.close(run.id, { status: 'cancelled' });
        return { run_id, status: 'cancelled' };
      }
      const job = await jobRepository.findById(run.job_id);
      if (!job) {
        await service.close(run.id, { status: 'failed', error: 'The job was deleted' });
        return { run_id, status: 'failed' };
      }
      const t = iso(now());
      await db()('people_search_runs').where({ id: run.id }).update({ status: 'running', task_id: taskId ?? run.task_id, attempt: run.attempt + 1, started_at: run.started_at || t, updated_at: t, error: null });
      const isCancelled = async () => !!signal?.aborted || !!(await db()('people_search_runs').where({ id: run.id }).first())?.cancel_requested_at;
      const onProgress = async ({ progress, totals, cap }) =>
        service.update(run.id, { source_progress: JSON.stringify(progress), contacts_created: totals.created, contacts_linked: totals.linked, skipped_rejected: totals.rejected, skipped_suppressed: totals.suppressed, skipped_cap: totals.capped, cap_reached: cap.discovery_links >= cap.limit });
      let out;
      try {
        // The run's own targeting snapshot (null for runs created before M7.4: the original queries are used).
        out = await runDiscoverySources(job, { sources: run.options.sources, include_excluded: !!run.options.include_excluded, targeting: run.targeting, isCancelled, onProgress });
      } catch (err) {
        // The runner decides whether to retry; the run stays active (reconcile closes it if the task finally fails).
        await service.update(run.id, { error: String(err?.message || err).slice(0, 1000) });
        throw err;
      }
      if (signal?.aborted) {
        // Timed out or lost the lease: keep what was saved, and let the runner record the failed attempt.
        await service.update(run.id, { ...service.outcomePatch(out), error: String(signal.reason?.message || 'Aborted') });
        throw signal.reason instanceof Error ? signal.reason : new Error('Aborted');
      }
      const status = out.cancelled ? 'cancelled' : 'succeeded';
      await service.close(run.id, { status, extra: service.outcomePatch(out) });
      return { run_id, status, created: out.totals.created, linked: out.totals.linked, cap_reached: out.cap.reached };
    },

    /** Ask a run to stop. A queued run is cancelled at once (with its task); a running one stops after its current source. */
    async requestCancel(id, { cancelTask } = {}) {
      await service.reconcile({ runId: id });
      const run = await service.find(id);
      if (!run) throw notFound('Discovery run');
      if (!ACTIVE_RUN_STATUSES.includes(run.status)) throw conflict(`This run already ended (${run.status})`, { code: 'PEOPLE_RUN_NOT_ACTIVE' });
      if (run.trigger !== 'background') throw conflict('Only background runs can be cancelled', { code: 'PEOPLE_RUN_NOT_CANCELLABLE' });
      await service.update(id, { cancel_requested_at: run.cancel_requested_at || iso(now()) });
      if (run.status === 'queued' && run.task_id && cancelTask && (await cancelTask(run.task_id))) await service.close(id, { status: 'cancelled' });
      return service.find(id);
    },
  };
  return service;
}

export const peopleRunService = createPeopleRunService();
