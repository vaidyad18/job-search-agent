import crypto from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { scoreJob, SCORING_VERSION, DEFAULT_WEIGHTS } from './scorer.js';
import { discoveryPreferences } from '../jobDiscovery/preferences.js';

/**
 * Stored relevance scores (job_matches). A score is recalculated only when it is missing, when the preferences that
 * affect scoring (or the scoring version) changed — detected by prefs_hash — or when the job's scored fields were
 * edited (jobRepository.update deletes the row). Everything is deterministic and local: no AI, no network.
 */
const JOB_FIELDS = ['id', 'title', 'description', 'location', 'workplace_type', 'employment_type', 'experience_min', 'experience_max', 'experience_text', 'required_skills', 'nice_to_have_skills', 'tech_stack'];
const JSON_FIELDS = ['required_skills', 'nice_to_have_skills', 'tech_stack'];
export const REFRESH_LIMIT = 2000; // per request; anything beyond is scored on the next request

/** Hash of exactly what the score depends on. Schedule settings and min_score do not change scores. */
export function prefsHash(prefs) {
  const basis = {
    v: SCORING_VERSION,
    keywords: prefs.keywords || [],
    preferred_skills: prefs.preferred_skills || [],
    avoid_skills: prefs.avoid_skills || [],
    locations: prefs.locations || [],
    workplace_types: prefs.workplace_types || [],
    employment_types: prefs.employment_types || [],
    experience_min: prefs.experience_min ?? null,
    experience_max: prefs.experience_max ?? null,
    experience_keywords: prefs.experience_keywords || [],
    weights: { ...DEFAULT_WEIGHTS, ...(prefs.weights || {}) },
  };
  return crypto.createHash('sha256').update(JSON.stringify(basis)).digest('hex');
}

function parseRow(r) {
  const out = { ...r };
  for (const f of JSON_FIELDS) {
    try {
      out[f] = typeof r[f] === 'string' ? JSON.parse(r[f]) : r[f] || [];
    } catch {
      out[f] = [];
    }
  }
  return out;
}

/** What is stored and returned to the client: the explanation without internal fields. */
export function publicMatch(result) {
  const { gate: _gate, ...rest } = result;
  return rest;
}

export function parseMatch(row) {
  if (!row || row.match_details == null) return null;
  try {
    return JSON.parse(row.match_details);
  } catch {
    return null;
  }
}

export const matchService = {
  /** Score every job whose stored score is missing or stale (bounded). Returns how many were scored. */
  async refreshStale({ limit = REFRESH_LIMIT, db = getDb() } = {}) {
    const prefs = await discoveryPreferences.get(db);
    const hash = prefsHash(prefs);
    const rows = await db('jobs as j')
      .leftJoin('job_matches as m', 'm.job_id', 'j.id')
      .where((w) => w.whereNull('m.job_id').orWhere('m.prefs_hash', '<>', hash))
      .select(JOB_FIELDS.map((f) => `j.${f}`))
      .limit(limit);
    if (!rows.length) return 0;
    const now = new Date().toISOString();
    const records = rows.map((r) => {
      const m = publicMatch(scoreJob(parseRow(r), prefs));
      return { job_id: r.id, score: m.score, quality: m.quality, coverage: m.coverage, details: JSON.stringify(m), prefs_hash: hash, scored_at: now };
    });
    await db.transaction(async (trx) => {
      for (let i = 0; i < records.length; i += 200) {
        await trx('job_matches').insert(records.slice(i, i + 200)).onConflict('job_id').merge(['score', 'quality', 'coverage', 'details', 'prefs_hash', 'scored_at']);
      }
    });
    return records.length;
  },

  /** The stored (fresh) explanation of one job, scoring it first if needed. */
  async forJob(jobId, { db = getDb() } = {}) {
    await this.refreshStale({ db });
    return parseMatch(await db('job_matches').where({ job_id: jobId }).first({ match_details: 'details' }));
  },
};
