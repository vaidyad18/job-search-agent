import { getDb } from '../../db/connection.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { applicationRepository } from '../../repositories/applicationRepository.js';
import { companyService } from '../companies/companyService.js';
import { normalizeUrl, normalizeJobUrl } from '../../utils/normalize.js';
import { notFound, conflict } from '../../utils/errors.js';
import { extractJob, fetchJobDescription, JOB_FIELDS } from './extractionPipeline.js';
import { inferSeniority, inferJobCategory } from './facts.js';
import { hasJobDescription } from '../../ai/prompts/outreach.js';
import { resolveCompanyDomain } from '../companies/domainResolver.js';
import { companyRepository } from '../../repositories/companyRepository.js';

const isEmpty = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);

/**
 * A job saved with only company + title (no JD): classify the role from its title alone so discovery can still rank
 * contacts, marked "inferred" with source "title". Nothing about skills or requirements is filled in.
 */
function withTitleClassifications(fields) {
  if (hasJobDescription(fields)) return fields;
  const out = { ...fields, field_meta: { ...(fields.field_meta || {}) } };
  const infer = (f, value) => {
    if (!isEmpty(out[f]) || isEmpty(value)) return;
    out[f] = value;
    out.field_meta[f] = { status: 'inferred', confidence: 0.5, source: 'title' };
  };
  infer('seniority_level', inferSeniority(fields.title, null));
  infer('job_category', inferJobCategory(fields.title, []));
  return out;
}

async function findDuplicate({ job_url, source_type, ats_job_id }, excludeId) {
  const norm = normalizeJobUrl(job_url);
  const byUrl = norm && (await jobRepository.findByNormalizedUrl(norm));
  if (byUrl && byUrl.id !== excludeId) return byUrl;
  // Jobs saved before job-identifying parameters were kept are stored under the query-less form: such a row is the
  // same job only if its own URL canonicalizes to the same key (stripe.com/jobs/search?gh_jid=1 ≠ …?gh_jid=2).
  const legacy = normalizeUrl(job_url);
  if (legacy && legacy !== norm) {
    const old = await jobRepository.findByNormalizedUrl(legacy);
    if (old && old.id !== excludeId && normalizeJobUrl(old.job_url) === norm) return old;
  }
  const byAts = ats_job_id && ['greenhouse', 'lever', 'ashby'].includes(source_type) && (await jobRepository.findByAts(source_type, ats_job_id));
  if (byAts && byAts.id !== excludeId) return byAts;
  return null;
}

export const jobService = {
  fetchDescription: (url) => fetchJobDescription(url),

  async extract(input) {
    const result = await extractJob(input);
    const dup = await findDuplicate(result.draft);
    return { ...result, existing_job_id: dup?.id ?? null };
  },

  /**
   * Save a reviewed job: upsert company and create the job atomically.
   * `track` (default, the existing "Add job" flow): also create its application (status "saved"), feed_status "saved".
   * `track: false` (Job Feed): the job lands in the feed inbox (feed_status "new") with no application.
   */
  async create(input, { track = true } = {}) {
    const dup = await findDuplicate(input);
    if (dup) {
      const existing = await jobRepository.findById(dup.id);
      throw conflict('This job is already saved', { code: 'DUPLICATE_JOB', details: { job_id: dup.id, feed_status: existing?.feed_status ?? null, tracked: existing?.application_id != null } });
    }
    const { company: companyInput, ...rawFields } = input;
    const fields = withTitleClassifications(rawFields);
    const jobId = await getDb().transaction(async (trx) => {
      const { company } = await companyService.upsert(companyInput, trx);
      const id = await jobRepository.create(
        { ...fields, original_description: fields.original_description ?? fields.description, company_id: company.id, job_url_normalized: normalizeJobUrl(fields.job_url), feed_status: track ? 'saved' : 'new' },
        trx
      );
      if (track) await applicationRepository.create(id, trx);
      return id;
    });
    // Cheap, offline domain resolution (job URL / JD mentions) so email discovery has a domain to work with.
    const job = await this.get(jobId);
    if (!job.company_domain) await resolveCompanyDomain(await companyRepository.findById(job.company_id), job, { allowSearch: false });
    return this.get(jobId);
  },

  /**
   * Add (or replace) the job description of a saved job, e.g. one first saved with company + title only.
   * The JD runs through the normal extraction pipeline; extracted values fill only fields that are empty or were inferred
   * from the title — anything the user entered or reviewed is kept.
   */
  async addDescription(id, { description }) {
    const job = await this.get(id);
    const { draft, warnings } = await extractJob({ text: description, company_name: job.company_name, title: job.title });
    const meta = { ...(job.field_meta || {}) };
    const patch = { description: draft.description };
    if (!job.original_description) patch.original_description = draft.original_description;
    for (const f of Object.keys(JOB_FIELDS)) {
      if (['title', 'company_name', 'job_url'].includes(f)) continue;
      const replaceable = isEmpty(job[f]) || (meta[f]?.status === 'inferred' && meta[f]?.source === 'title');
      const found = draft.field_meta?.[f] && draft.field_meta[f].status !== 'not_found' && !isEmpty(draft[f]);
      if (replaceable && found) {
        patch[f] = draft[f];
        meta[f] = draft.field_meta[f];
      } else if (!meta[f] && draft.field_meta?.[f]) meta[f] = draft.field_meta[f];
    }
    patch.field_meta = meta;
    await jobRepository.update(id, patch);
    return { job: await this.get(id), warnings };
  },

  list: (query) => jobRepository.list(query),

  async get(id) {
    const job = await jobRepository.findById(id);
    if (!job) throw notFound('Job');
    return job;
  },

  async update(id, patch) {
    await this.get(id);
    const data = { ...patch };
    if (patch.job_url !== undefined) {
      const dup = await findDuplicate({ job_url: patch.job_url }, id);
      if (dup) throw conflict('Another saved job has this URL', { code: 'DUPLICATE_JOB', details: { job_id: dup.id } });
      data.job_url_normalized = normalizeJobUrl(patch.job_url);
    }
    await jobRepository.update(id, data);
    return this.get(id);
  },

  async remove(id) {
    await this.get(id);
    try {
      await jobRepository.delete(id);
    } catch (err) {
      if (String(err.code).startsWith('SQLITE_CONSTRAINT')) throw conflict('This job has sent emails linked to it and cannot be deleted. Mark the application as withdrawn instead.');
      throw err;
    }
  },
};
