import { search, searchErrorNote } from '../../../integrations/search/index.js';
import { normalizeLinkedInProfile, normalizePersonName } from '../../../utils/normalize.js';
import { containsPhrase } from '../../matching/scorer.js';
import { profileEvidence } from '../../contacts/profileEvidence.js';
import { classifyLevel, ROLE_REASON } from '../../contacts/roles.js';
import { parseProfile, currentEmployment, mainCompanyPage, REJECTIONS } from '../profileParser.js';
import { CATEGORY_ROLE } from '../targeting/extract.js';
import { linkedinTargetedQueries, placeTerm, dedupeQueries, profileQueries } from '../targeting/queries.js';

/**
 * Publicly indexed LinkedIn profiles found through a web search API.
 * Only the text the search engine returns is used; linkedin.com is never requested,
 * no login/session is used, and nothing on LinkedIn is automated.
 *
 * A person is kept only when their own work history shows a current, dated job at exactly this company
 * (../profileParser.js). A mention of the company in a post, a headline or a past job is not enough. That needs the full
 * profile text, which Tavily returns; Serper and Brave return short excerpts, so few people can be confirmed with them.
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

const ENGINEERING = new Set(['engineering_manager', 'hiring_manager', 'tech_lead', 'engineering_director', 'senior_engineer', 'engineer_ii', 'engineer', 'engineer_i']);
const TECH_WORD = /\b(tech(nical|nology)?|engineer(ing)?|software|developer|development|sde|swe|backend|frontend|full[- ]?stack|platform|devops|data|mobile|android|ios|qa|quality|architect)\b/i;
const NOT_SOFTWARE = /\b(maintenance|mechanical|civil|electrical|production|field|service|sales|structural|process) (engineer|technician)\b/i;
const NOT_TECH_TEAM = /\b(recruit\w*|staffing|talent|hr|human resources?|sales|marketing|operations|customer|support)\b/i;

/** Is this role useful for an engineering job? A bare "Team Lead" counts only if the profile says it is a technical one. */
function relevantRole(title, profile, targetRoles) {
  if (targetRoles.some((r) => containsPhrase(title, r))) return true;
  const level = classifyLevel(title);
  if (level === 'other' || NOT_SOFTWARE.test(title)) return false;
  if (level === 'tech_lead' && !TECH_WORD.test(title)) {
    const about = [profile.headline, profile.function_hint].filter(Boolean).join(' | ');
    return TECH_WORD.test(about) && !NOT_TECH_TEAM.test(`${title} ${about}`);
  }
  return true;
}

/**
 * One search result → { candidate } or { reason } (a key of REJECTIONS), or null when it isn't a profile.
 * Every field comes from the profile text; the role is the one listed for the current job, never the headline's.
 */
export function assessProfile(item, company, { job = {}, targeting = null, keepAllRoles = false } = {}) {
  const profile = parseProfile(item);
  if (!profile) return null;
  if (!profile.full_name) return { reason: 'no_name' };
  const e = currentEmployment(profile, company);
  if (!e.ok) return { reason: e.reason };
  const title = e.job.title.slice(0, 120);
  // Without a title we can read as engineering, the job itself decides: only engineering jobs filter by role.
  if (!keepAllRoles && ENGINEERING.has(classifyLevel(job.title || 'engineer')) && !relevantRole(title, profile, targeting?.roles || [])) return { reason: 'role_not_relevant' };
  const level = classifyLevel(title);
  return {
    candidate: {
      full_name: profile.full_name,
      designation: title,
      linkedin_url: profile.linkedin_url,
      location: profile.location,
      level,
      company_page: e.job.company_page,
      start: e.job.start.text,
      evidence: profileEvidence({ name: profile.full_name, title, company: e.job.company, start: e.job.start.text, companyPage: e.job.company_page }),
      notes: `Matched because their LinkedIn work history lists a current job at ${e.job.company}: ${title}, since ${e.job.start.text}. ${ROLE_REASON[level]}. Read from a search result, so it can be out of date: check the profile before writing.`,
    },
  };
}

// A profile can come back in several versions (older and newer copies). One that shows they left or work elsewhere beats
// one that shows a current job; a copy that merely lacks the details does not.
const CONTRADICTS = new Set(['past_job', 'newer_job_elsewhere', 'headline_conflict', 'other_company']);
export function mergeVerdicts(a, b) {
  if (!a) return b;
  const weight = (v) => (v.candidate ? 2 : CONTRADICTS.has(v.reason) ? 3 : 1);
  return weight(b) > weight(a) ? b : a;
}

// Who comes first when a run finds more people than a job may hold: a share for each group, then everyone else in order.
const GROUPS = [
  { levels: ['hiring_manager', 'engineering_manager', 'tech_lead'], share: 9 },
  { levels: ['senior_engineer'], share: 8 },
  { levels: ['recruiter', 'talent_acquisition'], share: 5 },
  { levels: ['engineer_ii', 'engineer'], share: 0 },
  { levels: ['engineering_director'], share: 0 },
  { levels: ['engineer_i'], share: 0 },
];
export function prioritize(people) {
  const groupOf = (p) => {
    const i = GROUPS.findIndex((g) => g.levels.includes(p.level));
    return i < 0 ? GROUPS.length : i;
  };
  const groups = Array.from({ length: GROUPS.length + 1 }, (_, i) => people.filter((p) => groupOf(p) === i));
  return [...groups.flatMap((g, i) => g.slice(0, GROUPS[i]?.share ?? 0)), ...groups.flatMap((g, i) => g.slice(GROUPS[i]?.share ?? 0))];
}

const sameJob = (c) => `${normalizePersonName(c.full_name)}|${c.designation.toLowerCase()}|${c.start}`;

/** A country Tavily can prefer, when the job or its target locations name one. */
const COUNTRIES = { india: 'india', usa: 'united states', us: 'united states', 'united states': 'united states', uk: 'united kingdom', 'united kingdom': 'united kingdom', canada: 'canada', germany: 'germany', singapore: 'singapore', australia: 'australia', ireland: 'ireland', netherlands: 'netherlands', france: 'france' };
export function searchCountry(job, targeting) {
  const places = (targeting?.locations || []).filter((l) => l.kind !== 'remote').map((l) => l.name);
  const found = new Set((places.length ? places : [job?.location]).filter(Boolean).map((p) => COUNTRIES[String(p).split(',').pop().trim().toLowerCase()] || null));
  return found.size === 1 ? [...found][0] : null;
}

export default {
  type: 'linkedin_search',
  label: 'LinkedIn profiles via web search',
  needsSearch: true,
  async discover({ job, company, options = {} }) {
    if (!search.configured()) return { candidates: [], notes: ['No search provider configured — set SEARCH_PROVIDER and an API key to find public LinkedIn profiles'] };
    const targeting = options.targeting || null;
    const fullText = search.provider() === 'tavily';
    const queries = fullText ? profileQueries(company, targeting) : buildQueries(job, company, targeting);
    const { results, errors, skipped } = await search.many(queries, fullText ? { num: 20, raw: true, country: searchCountry(job, targeting) } : { num: 10 });
    const notes = [`Ran ${results.length} ${search.provider()} quer${results.length === 1 ? 'y' : 'ies'}`];
    for (const e of errors) notes.push(searchErrorNote(e));
    if (skipped) notes.push(`${skipped} queries skipped (SEARCH_MAX_QUERIES limit)`);

    const verdicts = new Map();
    for (const { items } of results) {
      for (const item of items) {
        const v = assessProfile(item, company, { job, targeting, keepAllRoles: !!options.include_excluded });
        if (!v) continue;
        const key = normalizeLinkedInProfile(item.url);
        verdicts.set(key, mergeVerdicts(verdicts.get(key), v));
      }
    }
    const main = mainCompanyPage([...verdicts.values()].map((v) => v.candidate?.company_page));
    const rejected = {};
    const people = [];
    const jobs = new Set(); // name + current job: the same person with a second profile
    for (const v of verdicts.values()) {
      const page = v.candidate?.company_page;
      const reason = v.reason || (main && page && page !== main && !/\/\d+$/.test(page) ? 'other_company_page' : null) || (jobs.has(sameJob(v.candidate)) ? 'second_profile' : null);
      if (reason) rejected[reason] = (rejected[reason] || 0) + 1;
      else {
        jobs.add(sameJob(v.candidate));
        people.push(v.candidate);
      }
    }
    const candidates = prioritize(people).map(({ level, company_page, start, evidence, ...p }) => ({
      ...p,
      confidence: 0.75,
      source: { type: 'search_api', origin: 'search_snippet', url: p.linkedin_url, evidence, fields: ['full_name', 'designation', 'linkedin_url', p.location && 'location'].filter(Boolean) },
    }));
    const dropped = Object.values(rejected).reduce((a, b) => a + b, 0);
    if (verdicts.size) notes.push(`${candidates.length} of ${verdicts.size} profile(s) list a current job at ${company.name} in a relevant role`);
    if (dropped) notes.push(`${dropped} profile(s) not added: ${Object.entries(rejected).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${n} ${REJECTIONS[r]}`).join('; ')}`);
    if (!fullText && rejected.no_history) notes.push(`${search.provider()} returns only short excerpts, so current jobs often can't be confirmed; Tavily returns the full profile text`);
    return { candidates, notes, partial: errors.length > 0 };
  },
};
