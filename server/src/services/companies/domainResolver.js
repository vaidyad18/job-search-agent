import { companyRepository } from '../../repositories/companyRepository.js';
import { companyDomain } from './companyService.js';
import { domainFromUrl } from '../../utils/normalize.js';
import { search } from '../../integrations/search/index.js';
import { logger } from '../../config/logger.js';

const NOT_COMPANY = /(^|\.)(linkedin|facebook|twitter|x|instagram|youtube|glassdoor|indeed|naukri|wellfound|crunchbase|wikipedia|bloomberg|github|medium|greenhouse|lever|ashbyhq|workday|myworkdayjobs|smartrecruiters|google|gmail|outlook|yahoo|ambitionbox|zoominfo|rocketreach|apollo)\./;
const slug = (s) => String(s || '').toLowerCase().replace(/\b(inc|llc|ltd|limited|pvt|private|technologies|technology|labs|corp|co|gmbh|plc)\b/g, '').replace(/[^a-z0-9]/g, '');

/** Strip careers./jobs./boards. subdomains → registrable-looking domain. */
export function rootDomain(host) {
  if (!host) return null;
  const parts = host.toLowerCase().replace(/^www\./, '').split('.');
  while (parts.length > 2 && /^(careers?|jobs?|boards?|apply|work|join|talent|hiring|engineering|blog|en|www)$/.test(parts[0])) parts.shift();
  return parts.join('.');
}

/** A domain plausibly belongs to the company if its first label contains (or is contained in) the company slug. */
export function domainMatchesCompany(domain, companyName) {
  const label = String(domain || '').split('.')[0].replace(/[^a-z0-9]/g, '');
  const s = slug(companyName);
  const first = slug(String(companyName).split(/\s+/)[0]);
  if (!label || label.length < 3 || NOT_COMPANY.test(`${domain}`)) return false;
  return s.includes(label) || label.includes(s) || (first.length >= 3 && label.startsWith(first));
}

/**
 * Find the company's own domain without asking the user. Order: job URL host (if not an ATS/job board)
 * → JSON-LD website → domains mentioned in the JD that match the company name → web search for the official site.
 * Saves website/domain/domain_source on the company. Returns { domain, source, note }.
 */
export async function resolveCompanyDomain(company, job, { allowSearch = true } = {}) {
  if (company.domain) return { domain: company.domain, source: company.domain_source || 'existing' };
  const tryDomain = (d) => (d && companyDomain(`https://${d}`) && !NOT_COMPANY.test(`${d}.`) ? d : null);
  let found = null;

  const urlHost = rootDomain(domainFromUrl(job?.job_url));
  if (tryDomain(urlHost) && domainMatchesCompany(urlHost, company.name)) found = { domain: urlHost, source: 'url' };

  if (!found && job?.description) {
    const mentioned = [...new Set([...String(job.description).matchAll(/(?:@|https?:\/\/(?:www\.)?|\bwww\.)([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)].map((m) => rootDomain(m[1].toLowerCase())))];
    const d = mentioned.find((x) => tryDomain(x) && domainMatchesCompany(x, company.name));
    if (d) found = { domain: d, source: 'jd' };
  }

  if (!found && allowSearch && search.configured()) {
    try {
      const items = await search.query(`"${company.name}" official website`, { num: 8 });
      const d = items.map((i) => rootDomain(domainFromUrl(i.url))).find((x) => tryDomain(x) && domainMatchesCompany(x, company.name));
      if (d) found = { domain: d, source: 'search' };
    } catch (err) {
      logger.warn({ code: err.code }, 'domain resolution search failed');
    }
  }

  if (!found) return { domain: null, source: null, note: `Couldn't determine ${company.name}'s website — add it on the company page to enable email and blog discovery` };
  const other = await companyRepository.findByDomain(found.domain);
  if (other && other.id !== company.id) return { domain: null, source: null, note: `${found.domain} already belongs to "${other.name}" — set the website manually if this is the same company` };
  await companyRepository.update(company.id, { website: `https://${found.domain}`, domain: found.domain, domain_source: found.source });
  return { ...found, note: `Company website resolved to ${found.domain} (from ${found.source === 'url' ? 'the job URL' : found.source === 'jd' ? 'the job description' : 'web search'})` };
}
