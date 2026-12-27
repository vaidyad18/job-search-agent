import { isTeamInbox, independenceKey } from './identity.js';
import { readProfileEvidence, sameCompany } from '../profileEvidence.js';

/**
 * Current-employment status (M7.5): does this person work at the company now?
 *
 *   current          a source places them at the company, recently enough, with nothing newer against it
 *   possibly_former  newer evidence shows another employer ("now at", "joined", "currently at" another company)
 *   former          a source says "former", "ex-", "previously at", "alumni" about the company, and nothing newer
 *                    says otherwise; or you marked them as having left
 *   unknown          no usable evidence (historical evidence only, or last seen too long ago)
 *
 * A dated "Present" job read from the person's own LinkedIn work history (profileEvidence.js) is stronger than a snippet
 * that merely mentions the company, and replaces an older snippet of the same profile: up to 75% on its own, 80% with
 * other sources. Search text can still be out of date, so it never reaches a company page's confidence.
 *
 * Recency is judged from when the app last observed each source. A search-engine snippet can be months old when it
 * is fetched, so a snippet that only mentions the company never gives more than 60% confidence, and one not seen in the last 180 days gives
 * less; after a year it is "unknown". Your own mark always wins: newer automated evidence is listed next to it, never
 * applied over it. Job relevance, identity confidence and email trust are never inputs.
 */
export const EMPLOYMENT_VERSION = 1;
const DAY = 86_400_000;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fold = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');

/** "former … Acme", "ex-Acme", "previously at Acme", "Acme alumni": wording that places the person in the company's past. */
export function saysFormer(text, companyName) {
  const t = fold(text);
  const c = esc(fold(companyName).trim());
  if (!c) return false;
  return new RegExp(`\\b(former(ly)?|ex-|ex |previously|past|used to work|left)\\b[^.|·\\n]{0,40}\\b${c}\\b|\\b${c}\\b[^.|·\\n]{0,12}\\b(alumn(i|us|a)|ex-employee)\\b|\\bex-${c}\\b`).test(t);
}

/** "now at Globex", "joined Globex", "currently at Globex": another current employer named in the text, else null. */
export function otherEmployer(text, companyName) {
  const re = /\b(?:now (?:at|with)|currently (?:at|with)|joined|moved to|recently joined|working at)\s+([A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*){0,3})/g;
  const c = fold(companyName).trim();
  for (const m of String(text || '').matchAll(re)) {
    const name = m[1].trim();
    if (c && fold(name).includes(c)) continue;
    return name;
  }
  return null;
}

const mentions = (text, companyName) => {
  const c = fold(companyName).trim();
  return !!c && new RegExp(`\\b${esc(c)}\\b`).test(fold(text));
};
const dayStr = (d) => new Date(d).toISOString().slice(0, 10);

/**
 * @param contact       contacts row (employment_user_status / employment_user_marked_at = your mark)
 * @param observations  observations joined with their source (source_type, source_url, evidence_snippet)
 * @param sources       contact_sources rows
 * @param companyName   the company's name
 * @param now           Date
 * Returns { status, confidence (0..100), reasons: [string] }.
 */
export function employmentStatus({ contact, observations = [], sources = [], companyName = '', now = new Date() }) {
  const reasons = [];
  const auto = automated({ contact, observations, sources, companyName, now });
  const mark = contact.employment_user_status;
  if (mark === 'current' || mark === 'former') {
    reasons.push(mark === 'former' ? 'You marked this person as having left the company' : 'You confirmed this person still works at the company');
    const markedAt = contact.employment_user_marked_at ? new Date(contact.employment_user_marked_at).getTime() : 0;
    if (auto.status !== mark && auto.status !== 'unknown' && auto.latest && auto.latest > markedAt) reasons.push(`Newer evidence suggests "${auto.status.replace('_', ' ')}" (${auto.reasons[0]}); your mark is kept`);
    return { status: mark, confidence: 100, reasons };
  }
  return { status: auto.status, confidence: auto.confidence, reasons: auto.reasons };
}

function automated({ contact, observations, sources, companyName, now }) {
  if (isTeamInbox(contact)) return { status: 'unknown', confidence: 0, reasons: ['A team inbox, not an individual'], latest: 0 };
  // When each source was last observed (its newest observation; else when it was retrieved).
  const seen = new Map();
  for (const o of observations) {
    if (!o.source_id) continue;
    const t = new Date(o.last_observed_at).getTime();
    const cur = seen.get(o.source_id) || { t: 0, historical: true };
    seen.set(o.source_id, { t: Math.max(cur.t, t), historical: cur.historical && !!o.backfilled });
  }
  let facts = [];
  for (const s of sources) {
    if (s.source_type === 'manual' || s.origin === 'user' || s.origin === 'inferred') continue;
    const when = seen.get(s.id);
    const t = when?.t ?? (s.retrieved_at ? new Date(s.retrieved_at).getTime() : null);
    if (!t) continue;
    const text = `${s.evidence_snippet || ''}`;
    const profile = s.origin === 'search_snippet' ? readProfileEvidence(text) : null;
    if (profile) {
      const here = sameCompany(profile.company, { name: companyName }) || mentions(profile.company, companyName);
      facts.push({ t, former: false, other: null, current: here, companyPage: false, profile, url: s.source_url, key: independenceKey(s), search: true, historical: when ? when.historical : false });
      continue;
    }
    const companyPage = s.origin === 'company_controlled';
    const former = saysFormer(text, companyName);
    const other = !former ? otherEmployer(text, companyName) : null;
    const current = !former && !other && (companyPage || mentions(text, companyName));
    facts.push({ t, former, other, current, companyPage, url: s.source_url, key: independenceKey(s), search: s.origin === 'search_snippet' || s.source_type === 'search_api', historical: when ? when.historical : false });
  }
  // A profile's own work history replaces older, looser text about the same profile.
  const profiles = facts.filter((f) => f.profile);
  facts = facts.filter((f) => f.profile || !profiles.some((p) => p.url === f.url && p.t >= f.t));
  // The person's own title may say it ("Former Engineering Manager at Acme").
  const title = observations.find((o) => o.state === 'active' && o.field === 'designation' && o.normalized_value === fold(contact.designation || '').trim());
  if (contact.designation && /\b(former|ex-|previously)\b/i.test(contact.designation) && title?.source_id) {
    facts.push({ t: new Date(title.last_observed_at).getTime(), former: true, other: null, current: false, companyPage: false, search: false, historical: !!title.backfilled });
  }

  const latest = (pred) => facts.filter(pred).reduce((m, f) => Math.max(m, f.t), 0);
  const lastFormer = latest((f) => f.former);
  const lastOther = latest((f) => f.other);
  const lastCurrent = latest((f) => f.current && !f.historical);
  const latestAny = Math.max(lastFormer, lastOther, lastCurrent);
  const reasons = [];

  if (lastFormer && lastFormer >= lastCurrent) {
    reasons.push(`A source (last seen ${dayStr(lastFormer)}) describes them as a former employee ("former", "ex-", "previously at" or "alumni")`);
    return { status: 'former', confidence: lastCurrent ? 65 : 80, reasons: lastCurrent ? [...reasons, `An older source (${dayStr(lastCurrent)}) placed them at the company`] : reasons, latest: latestAny };
  }
  if (lastOther && lastOther > lastCurrent) {
    const f = facts.filter((x) => x.other && x.t === lastOther)[0];
    reasons.push(`Newer evidence (${dayStr(lastOther)}) names another employer: ${f.other}`);
    if (lastCurrent) reasons.push(`Last seen at the company ${dayStr(lastCurrent)}`);
    return { status: 'possibly_former', confidence: 65, reasons, latest: latestAny };
  }
  if (!lastCurrent) {
    const hist = facts.some((f) => f.current && f.historical);
    return { status: 'unknown', confidence: 0, reasons: [hist ? 'Only historical (pre-M7) evidence places them at the company' : 'No source places them at the company'], latest: latestAny };
  }

  const current = facts.filter((f) => f.current && !f.historical);
  const ageDays = Math.floor((now.getTime() - lastCurrent) / DAY);
  const companySeen = current.filter((f) => f.companyPage).reduce((m, f) => Math.max(m, f.t), 0);
  const companyAge = companySeen ? Math.floor((now.getTime() - companySeen) / DAY) : null;
  const profileSeen = current.some((f) => f.profile && now.getTime() - f.t <= 180 * DAY);
  let confidence;
  if (companyAge !== null && companyAge <= 180) {
    confidence = 85;
    reasons.push(`Named on a company page or the job posting ${companyAge} day(s) ago`);
  } else if (companyAge !== null && companyAge <= 365) {
    confidence = 70;
    reasons.push(`Named on a company page ${companyAge} days ago`);
  } else if (profileSeen && ageDays <= 180) {
    confidence = 75;
    const p = current.filter((f) => f.profile).sort((a, b) => b.t - a.t)[0].profile;
    reasons.push(`Their LinkedIn work history lists a current job there: ${p.title} at ${p.company} (${p.dates}); read from a search result, last seen ${ageDays} day(s) ago, and can be out of date`);
  } else if (ageDays <= 180) {
    confidence = 55;
    reasons.push(`Seen at the company ${ageDays} day(s) ago in a ${current.some((f) => f.search) ? 'search result' : 'public source'}; such text can be out of date`);
  } else {
    // A snippet or third-party page not seen for half a year is not evidence of current employment.
    return { status: 'unknown', confidence: 20, reasons: [`Last seen at the company ${ageDays} days ago (${dayStr(lastCurrent)}), outside a company page; too old to show current employment`], latest: latestAny };
  }
  const agreeing = new Set(current.map((f) => f.key)).size; // repeats and pages of the same site count once
  if (agreeing > 1) {
    confidence = Math.min(companyAge !== null && companyAge <= 180 ? 95 : profileSeen ? 80 : 60, confidence + 5 * (agreeing - 1));
    reasons.push(`${agreeing} independent sources place them at the company`);
  }
  if (lastFormer) reasons.push(`An older source (${dayStr(lastFormer)}) called them a former employee`);
  if (lastOther) reasons.push(`An older source (${dayStr(lastOther)}) named another employer`);
  if (lastFormer || lastOther) confidence = Math.min(confidence, 45);
  if (!current.some((f) => f.companyPage)) confidence = Math.min(confidence, profileSeen ? 80 : 60); // search text alone is never proof
  return { status: 'current', confidence, reasons, latest: latestAny };
}
