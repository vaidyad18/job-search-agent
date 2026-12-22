import { search, searchErrorNote } from '../../../integrations/search/index.js';
import { normalizeLinkedInProfile, normalizeCompanyName } from '../../../utils/normalize.js';
import { CATEGORY_ROLE } from '../targeting/extract.js';
import { linkedinTargetedQueries, placeTerm, dedupeQueries } from '../targeting/queries.js';

/**
 * Publicly indexed LinkedIn profiles found through a web search API.
 * Only the search engine's result title/snippet is used; linkedin.com is never requested,
 * no login/session is used, and nothing on LinkedIn is automated.
 */
// Ordered by outreach priority: managers → leads → senior → SDE II → area engineers → SDE I.
const ROLE_QUERIES = [
  'Engineering Manager', 'Hiring Manager', 'Technical Lead', 'Senior Software Engineer', 'SDE II', 'Software Engineering Manager',
  'Team Lead', 'Software Engineer II', 'Engineering Lead', 'Software Engineer', 'SDE I', 'Associate Software Engineer',
];

/**
 * Query variations, capped by SEARCH_MAX_QUERIES (and the provider budget, M7.3).
 *  - Without targeting (runs created before M7.4, or callers that pass none): the original role priority list + the
 *    job's engineering area (+ team keyword).
 *  - With the job's targeting (M7.4, from the run's snapshot): the targeted queries first (team/department, target
 *    roles, places, include toggles; see targeting/queries.js), then the original list fills whatever allowance is
 *    left, so a run never finds fewer people than before. In filter mode the fill is scoped to the target places too.
 */
export function buildQueries(job, company, targeting = null) {
  const legacy = legacyQueries(job, company);
  if (!targeting) return legacy;
  const loc = placeTerm(targeting);
  return dedupeQueries([...linkedinTargetedQueries(company, targeting), ...legacy.map((q) => (loc ? `${q} ${loc}` : q))]);
}

function legacyQueries(job, company) {
  const c = `"${company.name}"`;
  const area = CATEGORY_ROLE[job.job_category] || [];
  const roles = [...ROLE_QUERIES.slice(0, 3), ...area.slice(0, 1), ...ROLE_QUERIES.slice(3, 5), ...area.slice(1), ...ROLE_QUERIES.slice(5)];
  // Without a JD there is no team/stack to narrow on, so a technical recruiter is an early, useful contact.
  if (!String(job.description || '').trim()) roles.splice(3, 0, 'Technical Recruiter');
  const qs = [...new Set(roles)].map((r) => `site:linkedin.com/in "${r}" ${c}`);
  const team = String(job.department || '').split(/[,/&]/)[0].trim();
  if (team && team.length < 30) qs.splice(2, 0, `site:linkedin.com/in "Engineering Manager" ${c} "${team}"`);
  return qs;
}

const NAME_RE = /^[\p{L}][\p{L}'.-]+(?:\s+[\p{L}][\p{L}'.-]*){1,3}$/u;
const nrm = (s) => normalizeCompanyName(s);

/** Parse "Jane Doe - Engineering Manager - Acme | LinkedIn" + snippet into a candidate (or null). */
export function parseLinkedInResult(item, company) {
  const profile = normalizeLinkedInProfile(item.url);
  if (!profile) return null;
  const title = item.title.replace(/\s*[|·-]\s*LinkedIn\s*$/i, '').trim();
  const parts = title.split(/\s+[-–—|]\s+/).map((p) => p.trim()).filter(Boolean);
  const name = parts[0]?.replace(/,.*$/, '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
  if (!name || !NAME_RE.test(name) || /\d/.test(name)) return null;
  const cn = nrm(company.name);
  if (!cn || nrm(name).includes(cn)) return null;

  const text = `${title} ${item.snippet}`;
  const lowerText = text.toLowerCase();
  // Current-company association: company must be named, and not only as a former employer.
  if (!nrm(text).includes(cn)) return null;
  const at = lowerText.indexOf(company.name.toLowerCase());
  if (at >= 0 && /\b(former(ly)?|ex-|ex |previously|past|alumni|alumnus)\b[^.]{0,25}$/.test(lowerText.slice(Math.max(0, at - 30), at))) return null;

  // "Engineering Manager - Acme" or "Engineering Manager at Acme"
  let designation = null;
  for (const p of parts.slice(1)) {
    const [before, after] = p.split(/\s+(?:at|@)\s+/i);
    if (after && nrm(after).includes(cn) && before.length < 120) {
      designation = before.trim();
      break;
    }
    if (!designation && !nrm(p).includes(cn) && p.length < 120) designation = p;
  }
  if (!designation) {
    const m = item.snippet.match(/([A-Z][A-Za-z ,/&()-]{3,80}?)\s+(?:at|@)\s+/);
    if (m && nrm(item.snippet.slice(m.index, m.index + m[0].length + company.name.length + 2)).includes(cn)) designation = m[1].trim();
  }
  const loc = item.snippet.match(/Location:\s*([^·|\n]{2,60})/i)?.[1]?.trim() || null;
  return { full_name: name, designation, linkedin_url: item.url.split('?')[0], location: loc, evidence: text.slice(0, 400) };
}

export default {
  type: 'linkedin_search',
  label: 'LinkedIn profiles via web search',
  needsSearch: true,
  async discover({ job, company, options = {} }) {
    if (!search.configured()) return { candidates: [], notes: ['No search provider configured — set SEARCH_PROVIDER and an API key to find public LinkedIn profiles'] };
    const queries = buildQueries(job, company, options.targeting || null);
    const { results, errors, skipped } = await search.many(queries, { num: 10 });
    const notes = [`Ran ${results.length} ${search.provider()} quer${results.length === 1 ? 'y' : 'ies'}`];
    for (const e of errors) notes.push(searchErrorNote(e));
    if (skipped) notes.push(`${skipped} queries skipped (SEARCH_MAX_QUERIES limit)`);

    const seen = new Set();
    const candidates = [];
    let dropped = 0;
    for (const { query, items } of results) {
      for (const item of items) {
        const p = parseLinkedInResult(item, company);
        if (!p) {
          if (normalizeLinkedInProfile(item.url)) dropped++;
          continue;
        }
        const key = normalizeLinkedInProfile(p.linkedin_url);
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push({
          ...p,
          confidence: 0.6,
          notes: `Public LinkedIn profile found via ${search.provider()} search (snippet may be out of date).`,
          source: { type: 'search_api', origin: 'search_snippet', url: p.linkedin_url, evidence: `Search: ${query} → ${p.evidence}`, fields: ['full_name', p.designation && 'designation', 'linkedin_url', p.location && 'location'].filter(Boolean) },
        });
      }
    }
    if (dropped) notes.push(`${dropped} profile result(s) ignored (no clear current association with ${company.name}, or no valid name)`);
    return { candidates, notes, partial: errors.length > 0 };
  },
};
