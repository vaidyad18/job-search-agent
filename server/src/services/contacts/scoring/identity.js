import { domainFromUrl, normalizePersonName } from '../../../utils/normalize.js';
import { normalizeObserved } from '../trust.js';

/**
 * Identity confidence (M7.5, 0–100): is this a real person, and have we matched them correctly?
 *
 * Built only from identity evidence: who showed the name, whether the name and the company appear together, whether
 * independent sources agree, strong identifiers (LinkedIn, email, GitHub), and conflicts. Job relevance and email
 * deliverability are never inputs. Deterministic: the same evidence always gives the same score.
 *
 *   base (strongest origin that showed the name)        company page / posting 45 · self-published 35 ·
 *                                                         search snippet 30 · third-party page 25 · data provider 20 ·
 *                                                         historical (pre-M7) 20 · app-generated 0
 *   + name and company together in one source            +15 (once)
 *   + each further independent source showing the name   +10, at most +20
 *       (independent = distinct source type + website; repeats, and sources attached by name only, never count)
 *   + identifiers: LinkedIn profile +15 · email (user-confirmed/verified +10, public +5, inferred 0) · GitHub +5,
 *       at most +25 together
 *   − only one name word                                 −20
 *   − sources disagree on the name                       −15
 *   − two different LinkedIn profiles / GitHub users     −20
 *   − same-name contacts at the company                  −10 (−5 when this contact has a strong identifier)
 *   you added or confirmed the person                    at least 90
 */
export const IDENTITY_WEAK_BELOW = 40;
export const IDENTITY_VERSION = 1;

const NAME_BASE = { company_controlled: 45, self_published: 35, search_snippet: 30, third_party: 25, data_provider: 20, legacy: 20, inferred: 0, user: 90 };
const ORIGIN_WORDS = {
  company_controlled: 'a company page or the job posting',
  self_published: 'their own public profile',
  search_snippet: 'a search-result snippet',
  third_party: 'a third-party page',
  data_provider: 'an email-finder provider',
  legacy: 'historical (pre-M7) evidence',
  inferred: 'the app (a label, not an observation)',
  user: 'you',
};
const EMAIL_POINTS = { user_confirmed: 10, verified: 10, public: 5, inferred: 0 };

export const isTeamInbox = (c) => /hiring inbox$/i.test(c?.full_name || '') || /team inbox \(not an individual\)/i.test(c?.designation || '');
const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
export const levelOf = (score) => (score === null ? 'not_applicable' : score < IDENTITY_WEAK_BELOW ? 'weak' : score < 70 ? 'moderate' : 'strong');
/** Same independence rule as the evidence resolver: one vote per source type and website. */
export const independenceKey = (s) => `${s.source_type}|${domainFromUrl(s.source_url) || 'no-url'}`;

/**
 * @param contact       the contacts row (cached resolved values)
 * @param observations  active and inactive observations of this contact, each joined with its source columns
 * @param sources       contact_sources rows (with match_basis)
 * @param companyName   the company's name
 * @param sameNameCount other contacts at the same company with the same normalized name
 * Returns { score: 0..100 | null, level, reasons: [{ text, points }] }.
 */
export function identityConfidence({ contact, observations = [], sources = [], companyName = '', sameNameCount = 0 }) {
  if (isTeamInbox(contact)) return { score: null, level: 'not_applicable', reasons: [{ text: 'A team inbox, not an individual: identity does not apply', points: 0 }] };
  const reasons = [];
  const add = (points, text) => reasons.push({ text, points });
  const active = observations.filter((o) => o.state === 'active');
  const shownName = normalizeObserved('full_name', contact.full_name);
  const nameObs = active.filter((o) => o.field === 'full_name' && o.normalized_value === shownName);
  const sourceById = new Map(sources.map((s) => [s.id, s]));
  const nameSources = [...new Set(nameObs.map((o) => o.source_id).filter(Boolean))].map((id) => sourceById.get(id)).filter(Boolean);
  const userConfirmed = nameObs.some((o) => o.origin === 'user'); // you added the person or typed their name

  // Base: the strongest origin that showed this name (historical values count as historical, whatever their origin).
  let best = null;
  for (const o of nameObs) {
    const origin = o.backfilled ? 'legacy' : o.origin;
    if (best === null || (NAME_BASE[origin] ?? 0) > (NAME_BASE[best] ?? 0)) best = origin;
  }
  let score = 0;
  if (best === null) add(0, 'No source on record shows this name');
  else {
    score = NAME_BASE[best] ?? 0;
    add(score, `Name shown by ${ORIGIN_WORDS[best] || best}`);
  }

  // Name and company together in one source (the posting and company pages name the company by being on it).
  if (best !== 'user') {
    const cn = fold(companyName).trim();
    const fullName = fold(contact.full_name).trim();
    const together = nameSources.find((s) => s.origin === 'company_controlled' || (cn && fullName && fold(s.evidence_snippet).includes(cn) && fold(s.evidence_snippet).includes(fullName)));
    if (together) {
      score += 15;
      add(15, together.origin === 'company_controlled' ? 'Named on a page the company controls' : 'Name and company appear together in one source');
    }
  }

  // Independent agreement: distinct source type + website; sources attached by name only are not independent proof.
  const independent = new Set(nameSources.filter((s) => s.origin !== 'user' && s.match_basis !== 'name').map(independenceKey));
  if (independent.size > 1) {
    const pts = Math.min(20, (independent.size - 1) * 10);
    score += pts;
    add(pts, `${independent.size} independent sources show the same name`);
  }
  const byNameOnly = nameSources.filter((s) => s.match_basis === 'name').length;
  if (byNameOnly) add(0, `${byNameOnly} source(s) were attached by name only (possible duplicate); not counted as agreement`);

  // Strong identifiers (never deliverability).
  let ids = 0;
  const idNotes = [];
  const keyObs = (field) => active.filter((o) => o.field === field && o.origin !== 'inferred');
  if (contact.linkedin_url && keyObs('linkedin_url').length) {
    ids += 15;
    idNotes.push('LinkedIn profile');
  }
  if (contact.email) {
    const e = keyObs('email').find((o) => o.normalized_value === normalizeObserved('email', contact.email));
    const pts = e ? EMAIL_POINTS[e.trust] ?? 0 : 0;
    if (pts) {
      ids += pts;
      idNotes.push(e.trust === 'public' ? 'public email' : 'confirmed or company-published email');
    }
  }
  if (contact.github_username && keyObs('github_username').length) {
    ids += 5;
    idNotes.push('GitHub username');
  }
  if (ids) {
    const pts = Math.min(25, ids);
    score += pts;
    add(pts, `Strong identifier: ${idNotes.join(', ')}`);
  }

  // Penalties.
  if (normalizePersonName(contact.full_name).split(' ').filter(Boolean).length < 2) {
    score -= 20;
    add(-20, 'Only one name word is known');
  }
  const shownTrustRank = { user_confirmed: 4, verified: 3, public: 2, inferred: 1 };
  const shownTrust = Math.max(0, ...nameObs.map((o) => shownTrustRank[o.trust] || 0));
  const otherNames = new Set(active.filter((o) => o.field === 'full_name' && o.normalized_value !== shownName && (shownTrustRank[o.trust] || 0) >= shownTrust).map((o) => o.normalized_value));
  if (otherNames.size && best !== 'user') {
    score -= 15;
    add(-15, 'Another source gives a different name for this contact');
  }
  for (const [field, label] of [['linkedin_url', 'LinkedIn profiles'], ['github_username', 'GitHub usernames']]) {
    if (new Set(keyObs(field).map((o) => o.normalized_value)).size > 1) {
      score -= 20;
      add(-20, `Two different ${label} are linked to this contact`);
    }
  }
  if (sameNameCount > 0) {
    const strongKey = !!(contact.linkedin_url || contact.github_username || contact.email);
    const pts = strongKey ? 5 : 10;
    score -= pts;
    add(-pts, `${sameNameCount} other contact(s) at this company have the same name`);
  }

  if (userConfirmed && score < 90) {
    add(90 - score, 'You added or confirmed this person');
    score = 90;
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, level: levelOf(score), reasons };
}
