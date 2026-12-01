import { getDb } from '../../db/connection.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { applicationRepository } from '../../repositories/applicationRepository.js';
import { companyService } from '../companies/companyService.js';
import { normalizeUrl } from '../../utils/normalize.js';
import { notFound, conflict } from '../../utils/errors.js';
import { extractJob, fetchJobDescription } from './extractionPipeline.js';
import { resolveCompanyDomain } from '../companies/domainResolver.js';
import { companyRepository } from '../../repositories/companyRepository.js';

async function findDuplicate({ job_url, source_type, ats_job_id }, excludeId) {
  const norm = normalizeUrl(job_url);
  const byUrl = norm && (await jobRepository.findByNormalizedUrl(norm));
  if (byUrl && byUrl.id !== excludeId) return byUrl;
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

  /** Save a reviewed job: upsert company, create job and its application (status "saved") atomically. */
  async create(input) {
    const dup = await findDuplicate(input);
    if (dup) throw conflict('This job is already saved', { code: 'DUPLICATE_JOB', details: { job_id: dup.id } });
    const { company: companyInput, ...fields } = input;
    const jobId = await getDb().transaction(async (trx) => {
      const { company } = await companyService.upsert(companyInput, trx);
      const id = await jobRepository.create({ ...fields, original_description: fields.original_description ?? fields.description, company_id: company.id, job_url_normalized: normalizeUrl(fields.job_url) }, trx);
      await applicationRepository.create(id, trx);
      return id;
    });
    // Cheap, offline domain resolution (job URL / JD mentions) so email discovery has a domain to work with.
    const job = await this.get(jobId);
    if (!job.company_domain) await resolveCompanyDomain(await companyRepository.findById(job.company_id), job, { allowSearch: false });
    return this.get(jobId);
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
      data.job_url_normalized = normalizeUrl(patch.job_url);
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
