import { domainFromUrl, normalizeEmail, normalizeLinkedInProfile } from '../../utils/normalize.js';
import { sameOrgDomain } from '../discovery/emailFinder.js';

/**
 * M7.1 trust rules (deterministic). A value's trust comes only from where it was observed, never from relevance,
 * deliverability or how often the same source repeated it.
 *
 *   user_confirmed — you entered or confirmed it.
 *   verified       — published on a company-controlled page (job posting, the company's own site);
 *                    an email additionally has to be on the company's domain.
 *   public         — any other public source: search snippets, third-party pages, self-published profiles, data providers.
 *   inferred       — produced by the app (pattern guesses, labels such as "Acme hiring inbox"); never observed.
 *
 * Email statuses map one-to-one, so the sendable set (verified_public, user_confirmed) is unchanged.
 */
export const TRUST_RANK = { user_confirmed: 4, verified: 3, public: 2, inferred: 1 };
export const TRUST_TO_EMAIL_STATUS = { user_confirmed: 'user_confirmed', verified: 'verified_public', public: 'public_unverified', inferred: 'inferred' };
export const EMAIL_STATUS_TO_TRUST = { user_confirmed: 'user_confirmed', verified_public: 'verified', public_unverified: 'public', inferred: 'inferred', none: 'inferred' };
/** Same order as contactService.EMAIL_RANK (kept here to avoid an import cycle). */
const EMAIL_STATUS_RANK = { user_confirmed: 5, verified_public: 4, public_unverified: 3, inferred: 1, none: 0 };

const COMPANY_PAGE_TYPES = new Set(['team_page', 'company_website', 'blog']);

/** The company's own domain: its stored domain, else its website's host. */
export const companyDomainOf = (company) => (company?.domain || domainFromUrl(company?.website) || '').toLowerCase() || null;

/**
 * Origin of a discovery source. A source may declare its origin; a "company_controlled" claim is accepted only for the
 * job posting or a page whose host is on the company's domain (a redirect to another site loses the claim).
 * Declaring a weaker origin is always accepted.
 */
export function deriveOrigin({ type, url, origin: declared }, company) {
  if (type === 'manual') return 'user';
  if (declared === 'user') return 'third_party'; // only a manual source can speak for you
  const domain = companyDomainOf(company);
  const onCompanyHost = sameOrgDomain(domainFromUrl(url) || '', domain);
  if (declared === 'company_controlled' || (!declared && (type === 'job_posting' || COMPANY_PAGE_TYPES.has(type)))) {
    if (type === 'job_posting' || onCompanyHost) return 'company_controlled';
    return 'third_party';
  }
  if (declared) return declared;
  if (type === 'github') return 'self_published';
  if (type === 'search_api') return /(^|\.)linkedin\.com$/.test(domainFromUrl(url) || '') ? 'search_snippet' : 'third_party';
  return 'third_party';
}

/** Trust of one field's value observed from a source with this origin. */
export function fieldTrust(field, origin, value, company) {
  if (origin === 'user') return 'user_confirmed';
  if (origin === 'inferred' || origin === 'legacy') return origin === 'inferred' ? 'inferred' : 'public';
  if (origin !== 'company_controlled') return 'public';
  if (field === 'email') return sameOrgDomain(String(value).split('@')[1]?.toLowerCase() || '', companyDomainOf(company)) ? 'verified' : 'public';
  return 'verified';
}

/**
 * Trust + exact status of an observed email. A source's own claim (e.g. a provider saying "pattern guess") can only
 * lower the result, never raise it above what the origin allows.
 */
export function emailObservation(origin, email, declaredStatus, company) {
  let trust = fieldTrust('email', origin, email, company);
  let status = TRUST_TO_EMAIL_STATUS[trust];
  if (declaredStatus && declaredStatus in EMAIL_STATUS_RANK && EMAIL_STATUS_RANK[declaredStatus] < EMAIL_STATUS_RANK[status]) {
    status = declaredStatus;
    trust = EMAIL_STATUS_TO_TRUST[status];
  }
  return { trust, email_status: status };
}

export const maxEmailStatus = (a, b) => ((EMAIL_STATUS_RANK[b] ?? -1) > (EMAIL_STATUS_RANK[a] ?? -1) ? b : a);
export const maxTrust = (a, b) => ((TRUST_RANK[b] ?? 0) > (TRUST_RANK[a] ?? 0) ? b : a);

/** Normalised form used to group equal values of a field. */
export function normalizeObserved(field, value) {
  const s = String(value ?? '').trim();
  if (field === 'email') return normalizeEmail(s);
  if (field === 'linkedin_url') return normalizeLinkedInProfile(s) || s.toLowerCase();
  if (field === 'github_username') return s.toLowerCase();
  return s.toLowerCase().replace(/\s+/g, ' ');
}

/** The legacy verification_status written for a new discovered contact, from the trust of its name. */
export const legacyVerificationFor = (nameTrust) => ({ user_confirmed: 'user_provided', verified: 'verified_public', public: 'none', inferred: 'inferred' })[nameTrust] || 'none';
