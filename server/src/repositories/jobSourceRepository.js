import { getDb } from '../db/connection.js';
import { toBool } from './helpers.js';

const source = (r) => (r ? { ...r, enabled: toBool(r.enabled) } : r);
const posting = (r) => {
  if (!r) return r;
  let reasons = [];
  try {
    reasons = JSON.parse(r.match_reasons || '[]');
  } catch {
    /* keep [] */
  }
  return { ...r, match_reasons: Array.isArray(reasons) ? reasons : [] };
};

/** Discovery sources (followed boards), their run history and the postings they produced. Times are ISO strings. */
export const jobSourceRepository = {
  async list(db = getDb()) {
    const rows = await db('job_sources as s')
      .select('s.*')
      .select(db.raw('(SELECT COUNT(*) FROM job_source_postings p WHERE p.source_id = s.id) AS jobs_total'))
      .orderBy('s.company_name')
      .orderBy('s.id');
    return rows.map((r) => ({ ...source(r), jobs_total: Number(r.jobs_total) }));
  },
  async findById(id, db = getDb()) {
    return source(await db('job_sources').where({ id }).first());
  },
  async findByBoard({ platform, region, board_token }, db = getDb()) {
    return source(await db('job_sources').where({ platform, region }).whereRaw('lower(board_token) = lower(?)', [board_token]).first());
  },
  async listEnabled(db = getDb()) {
    return (await db('job_sources').where({ enabled: true }).orderBy('id')).map(source);
  },
  async create(data, now, db = getDb()) {
    const [id] = await db('job_sources').insert({ ...data, created_at: now, updated_at: now });
    return this.findById(id, db);
  },
  async update(id, data, now, db = getDb()) {
    await db('job_sources').where({ id }).update({ ...data, updated_at: now });
    return this.findById(id, db);
  },
  async delete(id, db = getDb()) {
    return db('job_sources').where({ id }).del();
  },

  // ---- runs ----
  async startRun({ source_id, task_id, trigger, now }, db = getDb()) {
    const [id] = await db('job_source_runs').insert({ source_id, task_id: task_id ?? null, trigger, status: 'running', started_at: now });
    return id;
  },
  async finishRun(id, data, db = getDb()) {
    await db('job_source_runs').where({ id }).update(data);
  },
  async runningRuns(source_id, db = getDb()) {
    return db('job_source_runs as r')
      .leftJoin('tasks as t', 't.id', 'r.task_id')
      .where({ 'r.source_id': source_id, 'r.status': 'running' })
      .select('r.*', 't.status as task_status', 't.lease_expires_at as task_lease_expires_at');
  },
  async interruptRun(id, now, db = getDb()) {
    await db('job_source_runs').where({ id, status: 'running' }).update({ status: 'interrupted', finished_at: now, error: 'Interrupted: the app stopped before this run finished' });
  },
  async runsForSource(source_id, { limit = 20 } = {}, db = getDb()) {
    return db('job_source_runs').where({ source_id }).orderBy('started_at', 'desc').orderBy('id', 'desc').limit(limit);
  },
  async latestRun(source_id, db = getDb()) {
    return db('job_source_runs').where({ source_id }).orderBy('started_at', 'desc').orderBy('id', 'desc').first();
  },
  async recentRuns({ limit = 10 } = {}, db = getDb()) {
    return db('job_source_runs as r').join('job_sources as s', 's.id', 'r.source_id').select('r.*', 's.company_name', 's.platform').orderBy('r.started_at', 'desc').orderBy('r.id', 'desc').limit(limit);
  },

  // ---- postings ----
  async findPosting(source_id, external_id, db = getDb()) {
    return posting(await db('job_source_postings').where({ source_id, external_id }).first());
  },
  async insertPosting(data, db = getDb()) {
    await db('job_source_postings').insert({ ...data, match_reasons: JSON.stringify(data.match_reasons || []) });
  },
  async updatePosting(id, data, db = getDb()) {
    const patch = { ...data };
    if (patch.match_reasons) patch.match_reasons = JSON.stringify(patch.match_reasons);
    await db('job_source_postings').where({ id }).update(patch);
  },
  /** Discovery metadata for jobs, keyed by job id: the most recently seen posting and its source. */
  async metaForJobs(jobIds, db = getDb()) {
    if (!jobIds.length) return new Map();
    const rows = await db('job_source_postings as p')
      .join('job_sources as s', 's.id', 'p.source_id')
      .whereIn('p.job_id', jobIds)
      .select('p.job_id', 'p.source_id', 'p.external_id', 'p.posted_at', 'p.first_seen_at', 'p.last_seen_at', 'p.match_reasons', 'p.link_reason', 's.platform', 's.board_token', 's.region', 's.company_name')
      .orderBy('p.last_seen_at', 'asc')
      .orderBy('p.id', 'asc');
    const out = new Map();
    const all = new Map();
    for (const r of rows.map(posting)) {
      out.set(r.job_id, r); // later (more recent) rows win
      all.set(r.job_id, [...(all.get(r.job_id) || []), r]);
    }
    for (const [jobId, r] of out) r.postings = all.get(jobId).map((p) => ({ source_id: p.source_id, platform: p.platform, company_name: p.company_name, link_reason: p.link_reason }));
    return out;
  },

  // ---- overview ----
  async counts({ since }, db = getDb()) {
    const [{ total }] = await db('job_source_postings').countDistinct({ total: 'job_id' });
    const [{ recent }] = await db('job_source_runs').where('started_at', '>=', since).sum({ recent: 'jobs_new' });
    return { total: Number(total), recent: Number(recent || 0) };
  },
};
