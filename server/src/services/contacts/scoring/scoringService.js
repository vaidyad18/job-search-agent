import crypto from 'node:crypto';
import { getDb } from '../../../db/connection.js';
import { identityConfidence, IDENTITY_VERSION, levelOf } from './identity.js';
import { employmentStatus, EMPLOYMENT_VERSION } from './employment.js';
import { jobRelevance, RELEVANCE_VERSION } from './relevance.js';
import { gating } from './gating.js';
import { EMAIL_STATUS_TO_TRUST } from '../trust.js';
import { targetingService as defaultTargeting } from '../../discovery/targeting/targetingService.js';

/**
 * Storage and freshness of the M7.5 measures.
 *
 * Identity and employment are per contact (contacts.identity_* / employment_*). They are recomputed when the
 * contact's evidence changes (every write path calls refreshContact), when a same-name contact appears or goes
 * (markStale), and otherwise at most once a day, because employment recency depends on the date. A read recomputes
 * only contacts whose stamp is missing, outdated or older than a day.
 *
 * Relevance is per job (job_contacts.relevance_*). Each row stores a hash of every input (the person's details and
 * sources, the job's fields, the targeting used, the opt-in AI result). A read recomputes only rows whose hash no
 * longer matches, so editing targeting, the job or a person's details recalculates on the next read, and nothing
 * else is recalculated.
 */
export const SCORES_VERSION = IDENTITY_VERSION * 100 + EMPLOYMENT_VERSION;
export const SCORES_MAX_AGE_MS = 24 * 3_600_000;

const parse = (v, fallback) => {
  if (v === null || v === undefined) return fallback;
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
};
const iso = (d) => new Date(d).toISOString();
const sha = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);

/** The targeting parts relevance reads (a run snapshot and the effective targeting have the same shape). */
const targetingKey = (t) => (t ? { teams: t.teams || [], departments: t.departments || [], roles: t.roles || [], locations: (t.locations || []).map((l) => [l.name, l.kind]), location_mode: t.location_mode || 'any', include: t.include || {}, seniority: t.seniority || null } : null);
const jobKey = (job) => ({ title: job.title || '', seniority_level: job.seniority_level || null, required_skills: parse(job.required_skills, []) || [], department: job.department || null, job_category: job.job_category || null });

export function createScoringService({ now = () => new Date(), db: dbOverride, targeting = defaultTargeting } = {}) {
  const getDbc = () => dbOverride || getDb();

  async function loadEvidence(ids, db) {
    if (!ids.length) return { obs: new Map(), srcs: new Map() };
    const obs = await db('contact_observations').whereIn('contact_id', ids).select('id', 'contact_id', 'field', 'normalized_value', 'source_id', 'origin', 'trust', 'state', 'backfilled', 'last_observed_at');
    const srcs = await db('contact_sources').whereIn('contact_id', ids).select('id', 'contact_id', 'source_type', 'source_url', 'origin', 'evidence_snippet', 'match_basis', 'retrieved_at');
    const group = (rows) => rows.reduce((m, r) => (m.get(r.contact_id) || m.set(r.contact_id, []).get(r.contact_id)).push(r) && m, new Map());
    return { obs: group(obs), srcs: group(srcs) };
  }

  const service = {
    /** Recompute identity and employment for these contacts and store them (no updated_at change: not your edit). */
    async refreshContacts(ids, db = getDbc()) {
      ids = [...new Set(ids.filter(Boolean))];
      if (!ids.length) return 0;
      const contacts = await db('contacts as k').join('companies as c', 'c.id', 'k.company_id').whereIn('k.id', ids).select('k.*', 'c.name as company_name');
      const { obs, srcs } = await loadEvidence(ids, db);
      const names = await db('contacts')
        .whereIn('company_id', [...new Set(contacts.map((c) => c.company_id))])
        .whereIn('normalized_name', [...new Set(contacts.map((c) => c.normalized_name).filter(Boolean))])
        .select('id', 'company_id', 'normalized_name');
      const t = now();
      for (const c of contacts) {
        const input = { contact: c, observations: obs.get(c.id) || [], sources: srcs.get(c.id) || [], companyName: c.company_name };
        const sameNameCount = c.normalized_name ? names.filter((n) => n.company_id === c.company_id && n.normalized_name === c.normalized_name && n.id !== c.id).length : 0;
        const id = identityConfidence({ ...input, sameNameCount });
        const emp = employmentStatus({ ...input, now: t });
        await db('contacts')
          .where({ id: c.id })
          .update({
            identity_confidence: id.score,
            identity_reasons: JSON.stringify(id.reasons),
            employment_status: emp.status,
            employment_confidence: emp.confidence,
            employment_reasons: JSON.stringify(emp.reasons),
            employment_checked_at: iso(t),
            scores_version: SCORES_VERSION,
            scores_computed_at: iso(t),
          });
      }
      return contacts.length;
    },

    refreshContact(id, db = getDbc()) {
      return service.refreshContacts([id], db);
    },

    /** Same-name contacts at a company: their identity depends on each other (the same-name penalty). */
    async markSameNameStale(companyId, normalizedName, db = getDbc()) {
      if (!normalizedName) return;
      await db('contacts').where({ company_id: companyId, normalized_name: normalizedName }).update({ scores_computed_at: null });
    },

    /** Recompute only the contacts whose stored measures are missing, outdated or more than a day old. */
    async ensureContacts(ids, db = getDbc()) {
      if (!ids.length) return 0;
      const cutoff = iso(now().getTime() - SCORES_MAX_AGE_MS);
      const stale = await db('contacts')
        .whereIn('id', ids)
        .where((w) => w.whereNull('scores_computed_at').orWhereNot('scores_version', SCORES_VERSION).orWhereNull('scores_version').orWhere('scores_computed_at', '<', cutoff))
        .pluck('id');
      return service.refreshContacts(stale, db);
    },

    /**
     * Relevance of one person for one job, with the hash of its inputs. `snapshot` is a discovery run's targeting
     * snapshot (used while that run links people); otherwise the job's current effective targeting.
     */
    async relevanceRow(job, contact, { snapshot = null, effective = null, sourceTexts = null, ai = null, db = getDbc() } = {}) {
      const t = snapshot || effective || (await targeting.get(job.id)).effective;
      const texts = sourceTexts ?? (await db('contact_sources').where({ contact_id: contact.id }).orderBy('id').pluck('evidence_snippet')).filter(Boolean);
      const r = jobRelevance({ contact, job: { ...job, required_skills: parse(job.required_skills, []) }, targeting: t, texts, ai });
      const hash = sha([RELEVANCE_VERSION, { d: contact.designation, dep: contact.department, l: contact.location, n: contact.notes, r: contact.review_status }, texts, jobKey(job), targetingKey(t), ai]);
      return { relevance_score: r.score, relevance_components: JSON.stringify(r.components), relevance_reason: r.reason, relevance_version: RELEVANCE_VERSION, relevance_inputs_hash: hash, relevance_computed_at: iso(now()) };
    },

    /**
     * Make every measure shown for this job current: identity/employment of its people (if stale) and each link's
     * relevance (if any input changed). Returns the number of relevance rows recomputed.
     */
    async ensureJob(jobId, db = getDbc()) {
      const job = await db('jobs').where({ id: jobId }).first();
      if (!job) return 0;
      const links = await db('job_contacts as jc').join('contacts as k', 'k.id', 'jc.contact_id').where('jc.job_id', jobId).select('k.*', 'jc.relevance_inputs_hash', 'jc.relevance_version', 'jc.ai_relevance', 'jc.ai_relevance_reason');
      if (!links.length) return 0;
      await service.ensureContacts(links.map((l) => l.id), db);
      const effective = (await targeting.get(jobId)).effective;
      const srcRows = await db('contact_sources').whereIn('contact_id', links.map((l) => l.id)).orderBy('id').select('contact_id', 'evidence_snippet');
      const texts = srcRows.reduce((m, r) => (r.evidence_snippet && (m.get(r.contact_id) || m.set(r.contact_id, []).get(r.contact_id)).push(r.evidence_snippet), m), new Map());
      let n = 0;
      for (const l of links) {
        const ai = l.ai_relevance !== null && l.ai_relevance !== undefined ? { score: l.ai_relevance, reason: l.ai_relevance_reason } : null;
        const row = await service.relevanceRow(job, l, { effective, sourceTexts: texts.get(l.id) || [], ai, db });
        if (row.relevance_inputs_hash === l.relevance_inputs_hash && l.relevance_version === RELEVANCE_VERSION) continue;
        await db('job_contacts').where({ job_id: jobId, contact_id: l.id }).update(row);
        n++;
      }
      return n;
    },
  };
  return service;
}

export const scoringService = createScoringService();

// ---------------------------------------------------------------------------------------------------------------
// Views: the four measures, each with its explanation, kept apart.

export function identityView(c) {
  const score = c.identity_confidence ?? null;
  const computed = c.scores_computed_at !== null && c.scores_computed_at !== undefined;
  return { confidence: score, level: computed ? levelOf(score) : 'not_scored', weak: computed && score !== null && score < 40, reasons: parse(c.identity_reasons, []) };
}
export function employmentView(c) {
  return {
    status: c.employment_status || 'unknown',
    confidence: c.employment_confidence ?? null,
    reasons: parse(c.employment_reasons, []),
    checked_at: c.employment_checked_at || null,
    user_marked: c.employment_user_status || null,
    user_marked_at: c.employment_user_marked_at || null,
  };
}
/** Email trust is the M7.1 label of the shown address; deliverability is listed beside it and never changes it. */
export function emailTrustView(c, eligibility) {
  return {
    trust: c.email ? EMAIL_STATUS_TO_TRUST[c.email_status] || 'inferred' : null,
    email_status: c.email ? c.email_status : 'none',
    sendable: !!eligibility?.can_email,
    block_reason: eligibility?.email_block_reason ?? null,
    deliverability: { status: c.email_deliverability || 'unknown', checked_at: c.email_deliverability_checked_at || null, provider: c.email_deliverability_provider || null, affects_trust: false },
  };
}
export function relevanceView(row) {
  return { score: row.relevance_score ?? null, components: parse(row.relevance_components, []), reason: row.relevance_reason || null, computed_at: row.relevance_computed_at || null, ai_included: row.ai_relevance !== null && row.ai_relevance !== undefined };
}
export const measuresOf = (c, eligibility) => ({ identity: identityView(c), employment: employmentView(c), email_trust: emailTrustView(c, eligibility), gating: gating(c) });
