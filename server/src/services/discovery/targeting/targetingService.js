import { getDb } from '../../../db/connection.js';
import { jobRepository } from '../../../repositories/jobRepository.js';
import { companyRepository } from '../../../repositories/companyRepository.js';
import { notFound } from '../../../utils/errors.js';
import { extractTargeting, EXTRACTOR_VERSION } from './extract.js';

/**
 * Job-specific people targeting (M7.4): one job_people_targets row per job.
 *
 * Two halves, never mixed:
 *  - suggestions: computed by the deterministic extractor from the job (with evidence). Refreshed automatically when
 *    the job's content changes (suggestions_hash) or the extractor changes. A refresh writes only suggestion columns.
 *  - your edits: teams, departments, roles, locations, location_mode and the include_* toggles. NULL = not edited.
 *    An edit always wins over a suggestion; setting a field back to null returns it to the suggestion (or default).
 *
 * The effective targeting (what discovery uses) = your edit ?? the suggestion ?? the default. Runs copy it into
 * people_search_runs.targeting_snapshot when they are created, so edits affect future runs only.
 *
 * Reachable from the background task: imports no AI, email-finder, Gmail, outreach or campaign code.
 */
export const INCLUDE_DEFAULTS = Object.freeze({ recruiters: true, hr_generalists: false, executives: false }); // D1
export const EDITABLE_LISTS = ['teams', 'departments', 'roles', 'locations'];
const INCLUDE_COLUMNS = { recruiters: 'include_recruiters', hr_generalists: 'include_hr_generalists', executives: 'include_executives' };
const SNAPSHOT_VERSION = 1;

const parse = (v, fallback) => {
  if (v == null) return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};
const bool = (v) => (v == null ? null : !!v);

function suggestionColumns(s, at) {
  return {
    suggested_teams: JSON.stringify(s.teams),
    suggested_departments: JSON.stringify(s.departments),
    suggested_roles: JSON.stringify(s.roles),
    suggested_locations: JSON.stringify(s.locations),
    suggested_location_mode: s.location_mode,
    suggested_location_mode_reason: s.location_mode_reason,
    suggested_work_mode: s.work_mode ? JSON.stringify(s.work_mode) : null,
    suggested_seniority: s.seniority ? JSON.stringify(s.seniority) : null,
    suggestion_notes: JSON.stringify(s.notes),
    suggestions_version: s.version,
    suggestions_hash: s.hash,
    suggested_at: at,
    updated_at: at,
  };
}

/** A remote target ("Remote (US)") is never a place to filter by. Edited strings are classified the same way. */
const locationKind = (name) => (/\b(remote|anywhere|worldwide)\b/i.test(name) ? 'remote' : 'custom');

/** The API view: suggestions and your edits separately, plus the effective targeting and where each part came from. */
export function targetingView(row) {
  const suggested = {
    teams: parse(row.suggested_teams, []),
    departments: parse(row.suggested_departments, []),
    roles: parse(row.suggested_roles, []),
    locations: parse(row.suggested_locations, []),
    location_mode: row.suggested_location_mode,
    location_mode_reason: row.suggested_location_mode_reason,
    work_mode: parse(row.suggested_work_mode, null),
    seniority: parse(row.suggested_seniority, null),
    notes: parse(row.suggestion_notes, []),
    version: row.suggestions_version,
    suggested_at: row.suggested_at,
  };
  const edits = {
    teams: parse(row.teams, null),
    departments: parse(row.departments, null),
    roles: parse(row.roles, null),
    locations: parse(row.locations, null),
    location_mode: row.location_mode ?? null,
    include: Object.fromEntries(Object.entries(INCLUDE_COLUMNS).map(([k, col]) => [k, bool(row[col])])),
    updated_at: row.user_updated_at ?? null,
  };
  const origin = {};
  const pick = (key) => {
    const edited = edits[key] != null;
    origin[key] = edited ? 'edited' : 'suggested';
    return edited ? edits[key] : suggested[key];
  };
  const locations = pick('locations');
  const effective = {
    teams: pick('teams').map((t) => (typeof t === 'string' ? t : t.name)),
    departments: pick('departments').map((d) => (typeof d === 'string' ? d : d.name)),
    roles: pick('roles').map((r) => (typeof r === 'string' ? r : r.name)),
    locations: locations.map((l) => (typeof l === 'string' ? { name: l, kind: locationKind(l) } : { name: l.name, kind: l.kind })),
    location_mode: pick('location_mode'),
    include: Object.fromEntries(
      Object.keys(INCLUDE_COLUMNS).map((k) => {
        origin[`include_${k}`] = edits.include[k] != null ? 'edited' : 'default';
        return [k, edits.include[k] ?? INCLUDE_DEFAULTS[k]];
      })
    ),
    work_mode: suggested.work_mode?.value ?? null,
    seniority: suggested.seniority?.value ?? null,
  };
  return { job_id: row.job_id, suggested, edits, effective, origin, created_at: row.created_at, updated_at: row.updated_at };
}

export function createTargetingService({ now = () => new Date(), db: dbOverride } = {}) {
  const db = () => dbOverride || getDb();
  const ts = () => now().toISOString();

  const service = {
    /**
     * Make sure the job has a targeting row with current suggestions. Creates it, or refreshes only the suggestion
     * columns when the job changed since they were computed. Your edits are never written here.
     */
    async ensure(jobId) {
      const job = await jobRepository.findById(jobId);
      if (!job) throw notFound('Job');
      const company = job.company_id ? await companyRepository.findById(job.company_id) : null;
      const row = await db()('job_people_targets').where({ job_id: jobId }).first();
      const s = extractTargeting(job, company);
      if (row && row.suggestions_hash === s.hash && row.suggestions_version === EXTRACTOR_VERSION) return row;
      const at = ts();
      const cols = suggestionColumns(s, at);
      // Insert, or on the unique job_id update the suggestion columns only (a concurrent first read is harmless).
      await db()('job_people_targets')
        .insert({ job_id: jobId, ...cols, created_at: at })
        .onConflict('job_id')
        .merge(Object.keys(cols));
      return db()('job_people_targets').where({ job_id: jobId }).first();
    },

    async get(jobId) {
      return targetingView(await service.ensure(jobId));
    },

    /**
     * Save your edits. Only the fields you send change; null returns a field to its suggestion/default. Lists are
     * validated and de-duplicated by the route schema. Suggestions are never changed here.
     */
    async update(jobId, patch) {
      await service.ensure(jobId);
      const cols = {};
      for (const key of EDITABLE_LISTS) if (key in patch) cols[key] = patch[key] == null ? null : JSON.stringify(patch[key]);
      if ('location_mode' in patch) cols.location_mode = patch.location_mode;
      for (const [k, col] of Object.entries(INCLUDE_COLUMNS)) if (patch.include && k in patch.include) cols[col] = patch.include[k];
      const at = ts();
      await db()('job_people_targets').where({ job_id: jobId }).update({ ...cols, user_updated_at: at, updated_at: at });
      return service.get(jobId);
    },

    /** The effective targeting, frozen for one run (people_search_runs.targeting_snapshot). */
    async snapshot(jobId) {
      const view = await service.get(jobId);
      return { version: SNAPSHOT_VERSION, captured_at: ts(), ...view.effective, origin: view.origin };
    },
  };
  return service;
}

export const targetingService = createTargetingService();
