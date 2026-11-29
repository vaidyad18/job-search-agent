import { getDb } from '../../db/connection.js';
import { jobRepository } from '../../repositories/jobRepository.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { contactService } from '../contacts/contactService.js';
import { DISCOVERY_SOURCES } from './sources/index.js';
import { notFound } from '../../utils/errors.js';
import { logger } from '../../config/logger.js';

export const discoveryService = {
  sources: () => Object.values(DISCOVERY_SOURCES).map(({ type, label }) => ({ type, label })),

  /** Run selected sources for a job, save candidates (pending review), link and rank them. */
  async discoverForJob(jobId, sourceTypes) {
    const job = await jobRepository.findById(jobId);
    if (!job) throw notFound('Job');
    const results = [];
    const touched = new Set();

    for (const type of sourceTypes) {
      const src = DISCOVERY_SOURCES[type];
      if (!src) {
        results.push({ source: type, status: 'unavailable', found: 0, created: 0, notes: ['This source is not implemented yet'] });
        continue;
      }
      const company = await companyRepository.findById(job.company_id); // re-read: a source may update it (e.g. github_org)
      try {
        const { candidates, notes } = await src.discover({ job, company });
        let created = 0;
        await getDb().transaction(async (trx) => {
          for (const c of candidates) {
            if (!c.full_name?.trim()) continue;
            const r = await contactService.upsertDiscovered(company.id, c, trx);
            touched.add(r.id);
            if (r.created) created++;
          }
        });
        results.push({ source: type, label: src.label, status: 'ok', found: candidates.length, created, notes });
      } catch (err) {
        logger.warn({ source: type, code: err.code }, 'discovery source failed');
        results.push({ source: type, label: src.label, status: 'error', found: 0, created: 0, notes: [err.message] });
      }
    }
    for (const id of touched) await contactService.linkToJob(jobId, id);
    return { results, contacts: await contactService.forJob(jobId) };
  },
};
