import { search } from '../../../integrations/search/index.js';
import { normalizeLinkedInProfile, normalizeCompanyName } from '../../../utils/normalize.js';

/**
 * Publicly indexed LinkedIn profiles found through a web search API.
 * Only the search engine's result title/snippet is used; linkedin.com is never requested,
 * no login/session is used, and nothing on LinkedIn is automated.
 */
const ROLE_QUERIES = {
  1: ['Engineering Manager', 'Software Engineering Manager', 'Technical Lead', 'Team Lead', 'Hiring Manager'],
  2: ['Senior Software Engineer', 'SDE II', 'Software Engineer II'],
  3: ['Software Engineer I', 'SDE I', 'Associate Software Engineer'],
};
const CATEGORY_ROLE = { backend: 'Backend Engineer', frontend: 'Frontend Engineer', full_stack: 'Full Stack Engineer', mobile: 'Mobile Engineer', data: 'Data Engineer', machine_learning: 'Machine Learning Engineer', devops: 'Site Reliability Engineer', qa: 'SDET' };

export function buildQueries(job, company) {
  const c = `"${company.name}"`;
  const roles = [...ROLE_QUERIES[1].slice(0, 3)];
  if (CATEGORY_ROLE[job.job_category]) roles.push(CATEGORY_ROLE[job.job_category]);
  roles.push(...ROLE_QUERIES[2]);
  if (['intern', 'entry', 'mid'].includes(job.seniority_level)) roles.push(...ROLE_QUERIES[3].slice(0, 2));
  roles.push(...ROLE_QUERIES[1].slice(3));
  return [...new Set(roles)].map((r) => `site:linkedin.com/in "${r}" ${c}`);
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
  async discover({ job, company }) {
    if (!search.configured()) return { candidates: [], notes: ['No search provider configured — set SEARCH_PROVIDER and an API key to find public LinkedIn profiles'] };
    const queries = buildQueries(job, company);
    const { results, errors, skipped } = await search.many(queries, { num: 10 });
    const notes = [`Ran ${results.length} ${search.provider()} quer${results.length === 1 ? 'y' : 'ies'}`];
    for (const e of errors) notes.push(`Query failed (${e.query}): ${e.error}`);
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
          verification_status: 'verified_public',
          confidence: 0.6,
          notes: `Public LinkedIn profile found via ${search.provider()} search (snippet may be out of date).`,
          source: { type: 'search_api', url: p.linkedin_url, evidence: `Search: ${query} → ${p.evidence}`, fields: ['full_name', p.designation && 'designation', 'linkedin_url', p.location && 'location'].filter(Boolean) },
        });
      }
    }
    if (dropped) notes.push(`${dropped} profile result(s) ignored (no clear current association with ${company.name}, or no valid name)`);
    return { candidates, notes, partial: errors.length > 0 };
  },
};
