import crypto from 'node:crypto';
import { jobSourceRepository } from '../../repositories/jobSourceRepository.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { jobService } from '../jobs/jobService.js';
import { jobCreateSchema } from '../../schemas/jobs.js';
import { AppError, notFound, conflict } from '../../utils/errors.js';
import { parseBoard, listBoardJobs, normalizePosting, boardPublicUrl, platformLabel } from './boards.js';
import { matchJob } from './matching.js';
import { findCrossSourceDuplicate } from './duplicates.js';
import { matchService } from '../matching/matchService.js';
import { discoveryPreferences } from './preferences.js';
import { logger as baseLogger } from '../../config/logger.js';

/**
 * Automated job discovery: reads the public job boards the user follows and adds matching postings to the Job Feed
 * (feed_status "new"). It only reads public, unauthenticated board APIs, never sends anything, never starts outreach
 * and never changes a job's feed state (new / saved / dismissed / tracked).
 */
export const DISCOVER_TASK = 'discover_jobs';
export const MAX_NEW_JOBS_PER_RUN = 200; // the rest are picked up by the next run (they are not stored as seen)
export const MAX_POSTINGS_PER_RUN = 2000;
export const STALE_RUN_MS = 45 * 60_000; // longer than the task timeout: a "running" row older than this is dead
const DESCRIPTION_MAX = 60_000;
const log = baseLogger.child({ component: 'job-discovery' });

const iso = (d) => (d instanceof Date ? d : new Date(d)).toISOString();
const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
const clip = (s, n) => (typeof s === 'string' ? s.slice(0, n) : s);

/** Fields discovery may set on a job. Title, company, URL and feed state of an existing job are never changed. */
const FILLABLE = ['description', 'location', 'department', 'employment_type', 'workplace_type', 'application_url'];

function contentHash(n) {
  const basis = JSON.stringify([n.title, n.location, n.department, n.employment_type, n.workplace_type, n.description, n.job_url, n.application_url, n.posted_at]);
  return crypto.createHash('sha256').update(basis).digest('hex');
}

/** Normalized posting → Job Feed create input (validated with the normal job schema). null if it cannot be stored. */
function toJobInput(source, n) {
  const parsed = jobCreateSchema.safeParse({
    company: { name: source.company_name },
    title: clip(n.title, 300),
    description: clip(n.description || null, DESCRIPTION_MAX),
    location: clip(n.location, 300),
    department: clip(n.department, 200),
    employment_type: n.employment_type ?? null,
    workplace_type: n.workplace_type ?? null,
    job_url: n.job_url || null,
    application_url: n.application_url || null,
    source_type: source.platform,
    ats_job_id: String(n.ats_job_id),
    raw_extraction: { source: 'discovery', platform: source.platform, board: source.board_token, posted_at: n.posted_at ?? null, raw: n.raw ?? null },
  });
  return parsed.success ? parsed.data : null;
}

/** Only fill job fields that are empty, with values the posting actually has. */
function fillPatch(job, input) {
  const patch = {};
  for (const f of FILLABLE) if (isEmpty(job[f]) && !isEmpty(input[f])) patch[f] = input[f];
  if (patch.description && isEmpty(job.original_description)) patch.original_description = patch.description;
  return patch; // job_url is never changed: the job keeps the URL it was first saved with
}

async function applyPatch(jobId, patch) {
  if (Object.keys(patch).length) await jobRepository.update(jobId, patch);
}

function sourceView(s) {
  return { ...s, platform_label: platformLabel(s.platform), board_url: boardPublicUrl(s) };
}

export function createJobDiscoveryService({ now = () => new Date(), listJobs = listBoardJobs, pauseMs = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const service = {
    preferences: discoveryPreferences,

    // ---------- sources ----------
    async listSources() {
      const sources = await jobSourceRepository.list();
      return Promise.all(sources.map(async (s) => ({ ...sourceView(s), latest_run: (await jobSourceRepository.latestRun(s.id)) || null })));
    },

    async getSource(id) {
      const s = await jobSourceRepository.findById(id);
      if (!s) throw notFound('Source');
      return sourceView(s);
    },

    async addSource({ platform, board, company_name, enabled = true }) {
      const parsed = parseBoard(platform, board);
      const existing = await jobSourceRepository.findByBoard(parsed);
      if (existing) throw conflict(`You already follow this ${platformLabel(platform)} board`, { code: 'DUPLICATE_SOURCE', details: { source_id: existing.id } });
      const s = await jobSourceRepository.create({ ...parsed, company_name: company_name.trim(), enabled }, iso(now()));
      return sourceView(s);
    },

    async updateSource(id, patch) {
      const current = await this.getSource(id);
      const data = {};
      if (patch.company_name !== undefined) data.company_name = patch.company_name.trim();
      if (patch.enabled !== undefined) data.enabled = patch.enabled;
      if (patch.board !== undefined || patch.platform !== undefined) {
        const parsed = parseBoard(patch.platform ?? current.platform, patch.board ?? current.board_token);
        const other = await jobSourceRepository.findByBoard(parsed);
        if (other && other.id !== id) throw conflict(`You already follow this ${platformLabel(parsed.platform)} board`, { code: 'DUPLICATE_SOURCE', details: { source_id: other.id } });
        Object.assign(data, parsed);
      }
      if (!Object.keys(data).length) return current;
      return sourceView(await jobSourceRepository.update(id, data, iso(now())));
    },

    async deleteSource(id) {
      await this.getSource(id);
      // Postings and run history go with the source (FK cascade); the jobs it found stay in the Job Feed.
      await jobSourceRepository.delete(id);
    },

    runsForSource: async (id, { limit = 20 } = {}) => {
      await service.getSource(id);
      return jobSourceRepository.runsForSource(id, { limit });
    },

    // ---------- running ----------
    /**
     * Is another run of this source in progress? Dead "running" rows (the app stopped mid-run) are marked interrupted.
     * A run is live only while its task is running and holds an unexpired lease (or, without a task, for STALE_RUN_MS).
     */
    async isRunning(sourceId, currentTaskId = null) {
      const t = now();
      let live = false;
      for (const r of await jobSourceRepository.runningRuns(sourceId)) {
        const dead = r.task_id
          ? r.task_id === currentTaskId || r.task_status !== 'running' || !r.task_lease_expires_at || r.task_lease_expires_at < iso(t)
          : t.getTime() - new Date(r.started_at).getTime() > STALE_RUN_MS;
        if (dead) await jobSourceRepository.interruptRun(r.id, iso(t));
        else live = true;
      }
      return live;
    },

    /** Run one source now. Records a run row and the source's health. Never throws for board problems. */
    async runSource(sourceId, { trigger = 'manual', taskId = null, signal } = {}) {
      const source = await jobSourceRepository.findById(sourceId);
      if (!source) return { source_id: sourceId, status: 'missing' };
      if (await this.isRunning(sourceId, taskId)) return { source_id: sourceId, status: 'already_running' };

      const startedAt = iso(now());
      const runId = await jobSourceRepository.startRun({ source_id: sourceId, task_id: taskId, trigger, now: startedAt });
      const stats = { jobs_seen: 0, jobs_matched: 0, jobs_new: 0, jobs_updated: 0, jobs_unchanged: 0, jobs_skipped: 0 };
      try {
        const prefs = await discoveryPreferences.get();
        const postings = await listJobs(source, { signal });
        if (postings === null) throw new AppError(404, `The ${platformLabel(source.platform)} board “${source.board_token}” was not found. Check the board identifier.`, { code: 'BOARD_NOT_FOUND' });
        for (const raw of postings.slice(0, MAX_POSTINGS_PER_RUN)) {
          if (signal?.aborted) throw signal.reason || new Error('Aborted');
          stats.jobs_seen += 1;
          const outcome = await this.ingest(source, raw, prefs, { newSoFar: stats.jobs_new });
          stats[outcome === 'matched_existing' ? 'jobs_updated' : `jobs_${outcome}`] += 1;
          if (['new', 'updated', 'unchanged', 'matched_existing'].includes(outcome)) stats.jobs_matched += 1;
        }
        if (postings.length > MAX_POSTINGS_PER_RUN) stats.jobs_skipped += postings.length - MAX_POSTINGS_PER_RUN;
        // Score what this run added or changed now, so the feed does not have to (deterministic, local; non-fatal).
        await matchService.refreshStale().catch((err) => log.warn({ err: String(err?.message || err) }, 'Scoring after discovery failed'));
        const finishedAt = iso(now());
        await jobSourceRepository.finishRun(runId, { status: 'succeeded', finished_at: finishedAt, ...stats });
        await jobSourceRepository.update(sourceId, { last_run_at: startedAt, last_success_at: finishedAt, last_error: null, last_error_at: null, consecutive_failures: 0, last_job_count: postings.length }, finishedAt);
        return { source_id: sourceId, status: 'succeeded', run_id: runId, ...stats };
      } catch (err) {
        const message = String(err?.message || err).slice(0, 500);
        const finishedAt = iso(now());
        await jobSourceRepository.finishRun(runId, { status: 'failed', finished_at: finishedAt, error: message, ...stats });
        await jobSourceRepository.update(sourceId, { last_run_at: startedAt, last_error: message, last_error_at: finishedAt, consecutive_failures: (source.consecutive_failures || 0) + 1 }, finishedAt);
        log.warn({ sourceId, platform: source.platform, err: message }, 'Job discovery run failed');
        if (signal?.aborted) throw err; // the task itself was stopped (timeout / shutdown)
        return { source_id: sourceId, status: 'failed', run_id: runId, error: message, ...stats };
      }
    },

    /**
     * One posting → new | updated | unchanged | matched_existing | skipped.
     * Never changes feed_status, never overwrites a non-empty field, keeps the job's original URL.
     */
    async ingest(source, raw, prefs, { newSoFar = 0 } = {}) {
      const n = normalizePosting(source, raw);
      if (!n || !n.ats_job_id || !n.title) return 'skipped'; // no id or no title: nothing trustworthy to store
      const externalId = String(n.ats_job_id).slice(0, 100);
      const seenAt = iso(now());
      const hash = contentHash(n);
      const existing = await jobSourceRepository.findPosting(source.id, externalId);

      if (existing) {
        if (existing.content_hash === hash) {
          await jobSourceRepository.updatePosting(existing.id, { last_seen_at: seenAt });
          return 'unchanged';
        }
        const input = toJobInput(source, n);
        const job = await jobRepository.findById(existing.job_id);
        const patch = job && input ? fillPatch(job, input) : {};
        await applyPatch(existing.job_id, patch);
        const m = matchJob(n, prefs);
        await jobSourceRepository.updatePosting(existing.id, { last_seen_at: seenAt, content_hash: hash, posted_at: existing.posted_at || n.posted_at || null, ...(m.matched ? { match_reasons: m.reasons } : {}) });
        return 'updated';
      }

      const m = matchJob(n, prefs);
      if (!m.matched) return 'skipped';
      const input = toJobInput(source, n);
      if (!input) return 'skipped';
      // link_reason: why this posting belongs to the job (created | url | posting_id | similar).
      const link = (jobId, reason) => jobSourceRepository.insertPosting({ source_id: source.id, job_id: jobId, external_id: externalId, posted_at: n.posted_at || null, first_seen_at: seenAt, last_seen_at: seenAt, content_hash: hash, match_reasons: m.reasons, link_reason: reason });

      // An existing job (any feed state, tracked or not): link the posting, fill empty fields only, keep its state.
      const linkExisting = async (jobId, reason) => {
        const job = await jobRepository.findById(jobId);
        if (job) await applyPatch(jobId, fillPatch(job, input));
        await link(jobId, reason);
        return 'matched_existing';
      };

      const byAts = await jobRepository.findByAts(source.platform, input.ats_job_id);
      if (byAts) return linkExisting(byAts.id, 'posting_id');
      const similar = await findCrossSourceDuplicate(source, n);
      if (similar) return linkExisting(similar.job_id, 'similar');
      if (newSoFar >= MAX_NEW_JOBS_PER_RUN) return 'skipped';
      try {
        const job = await jobService.create(input, { track: false });
        await link(job.id, 'created');
        return 'new';
      } catch (err) {
        if (err?.code === 'DUPLICATE_JOB' && err.details?.job_id) return linkExisting(err.details.job_id, 'url');
        throw err;
      }
    },

    /** When an enabled source is due for a scheduled check: the interval, doubled per recent failure (max 8×, 48 h). */
    isDue(source, prefs, t = now()) {
      if (!source.last_run_at) return true;
      const factor = 2 ** Math.min(source.consecutive_failures || 0, 3);
      const wait = Math.min(prefs.interval_hours * 3_600_000 * factor, 48 * 3_600_000);
      return t.getTime() - new Date(source.last_run_at).getTime() >= wait - 60_000; // a minute of slack for the hourly tick
    },

    /**
     * The discover_jobs task. Scheduled: due, enabled sources (only if scheduled discovery is on). Manual: all enabled
     * sources, or one source. Sources run one after another with a pause between boards.
     */
    async runTask({ source_id, trigger = 'scheduled' } = {}, { signal, taskId = null } = {}) {
      const prefs = await discoveryPreferences.get();
      let sources;
      if (source_id) {
        const s = await jobSourceRepository.findById(source_id);
        sources = s ? [s] : [];
      } else {
        if (trigger === 'scheduled' && !prefs.scheduled_enabled) return { skipped: 'Scheduled discovery is turned off', sources: 0 };
        sources = await jobSourceRepository.listEnabled();
        if (trigger === 'scheduled') sources = sources.filter((s) => this.isDue(s, prefs));
      }
      const results = [];
      for (const [i, s] of sources.entries()) {
        if (signal?.aborted) break;
        if (i > 0 && pauseMs) await sleep(pauseMs);
        results.push(await this.runSource(s.id, { trigger, taskId, signal }));
      }
      const sum = (k) => results.reduce((a, r) => a + (r[k] || 0), 0);
      return { trigger, sources: results.length, succeeded: results.filter((r) => r.status === 'succeeded').length, failed: results.filter((r) => r.status === 'failed').length, jobs_new: sum('jobs_new'), jobs_updated: sum('jobs_updated') };
    },
  };
  return service;
}

export const jobDiscoveryService = createJobDiscoveryService();
