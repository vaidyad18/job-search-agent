import { domainFromUrl } from '../../utils/normalize.js';

const emailDomain = (e) => String(e || '').split('@')[1]?.toLowerCase() || '';
const sameOrg = (d, companyDomain) => !!companyDomain && (d === companyDomain || d.endsWith(`.${companyDomain}`));

/**
 * Status for an email found on a public page:
 *  verified_public   — published on the company's own page/job posting AND on the company's email domain
 *  public_unverified — publicly listed elsewhere (e.g. a personal GitHub profile), or a different domain
 * Guessed/pattern emails are never produced here.
 */
export function publicEmailStatus(email, { companyDomain, sourceUrl, companyControlled = false }) {
  if (!email) return 'none';
  const onCompanySite = companyControlled || sameOrg(domainFromUrl(sourceUrl) || '', companyDomain);
  return onCompanySite && sameOrg(emailDomain(email), companyDomain) ? 'verified_public' : 'public_unverified';
}
