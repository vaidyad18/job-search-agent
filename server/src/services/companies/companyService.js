import { getDb } from '../../db/connection.js';
import { companyRepository } from '../../repositories/companyRepository.js';
import { normalizeCompanyName, domainFromUrl } from '../../utils/normalize.js';
import { notFound, conflict } from '../../utils/errors.js';

/** Hosts that are job boards / ATSes, never a company's own domain. */
const NON_COMPANY_DOMAINS = /(greenhouse\.io|lever\.co|ashbyhq\.com|linkedin\.com|indeed\.|naukri\.com|glassdoor\.|workday|myworkdayjobs\.com|smartrecruiters\.com|wellfound\.com|github\.com)$/;

export function companyDomain(website) {
  const d = domainFromUrl(website);
  return d && !NON_COMPANY_DOMAINS.test(d) ? d : null;
}

export const companyService = {
  /** Find an existing company by domain, then normalized name; otherwise create. Fills missing fields on match. */
  async upsert({ name, website }, db = getDb()) {
    const normalized = normalizeCompanyName(name) || name.trim().toLowerCase();
    const domain = companyDomain(website);
    let company = (domain && (await companyRepository.findByDomain(domain, db))) || (await companyRepository.findByNormalizedName(normalized, db));
    if (company) {
      const patch = {};
      if (!company.website && website && domain) patch.website = website;
      if (!company.domain && domain) Object.assign(patch, { domain, domain_source: 'provided' });
      if (Object.keys(patch).length) company = await companyRepository.update(company.id, patch, db);
      return { company, created: false };
    }
    company = await companyRepository.create({ name: name.trim(), normalized_name: normalized, website: domain ? website : null, domain, domain_source: domain ? 'provided' : null }, db);
    return { company, created: true };
  },

  list: (query) => companyRepository.list(query),

  async get(id) {
    const c = await companyRepository.findById(id);
    if (!c) throw notFound('Company');
    return c;
  },

  async update(id, patch) {
    await this.get(id);
    const data = { ...patch };
    if (patch.name) {
      data.normalized_name = normalizeCompanyName(patch.name) || patch.name.toLowerCase();
      const other = await companyRepository.findByNormalizedName(data.normalized_name);
      if (other && other.id !== id) throw conflict(`Another company named "${other.name}" already exists`, { details: { company_id: other.id } });
    }
    if (patch.website !== undefined) data.domain = companyDomain(patch.website);
    if (data.domain) {
      const other = await companyRepository.findByDomain(data.domain);
      if (other && other.id !== id) throw conflict(`Domain ${data.domain} already belongs to "${other.name}"`, { details: { company_id: other.id } });
    }
    return companyRepository.update(id, data);
  },
};
