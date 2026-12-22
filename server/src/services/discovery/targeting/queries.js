/**
 * Search queries from a job's effective targeting (M7.4). Pure functions: no network.
 *
 * Order matters: queries run in this order until SEARCH_MAX_QUERIES or the provider budget (M7.3) stops them, so the
 * most specific come first:
 *   1. a target role at the company within a suggested/edited team (or a specific department when no team);
 *   2. a technical recruiter, when recruiters are included (D1);
 *   3. signal mode: the top role near each target place (a ranking signal, it excludes nobody);
 *   4. each target role at the company;
 *   5. executives / HR only when you included them.
 * In filter mode every query is scoped to the target places ("A" OR "B"). Remote targets are never used as query
 * terms. Duplicates are removed (case and spacing ignored).
 */
export const DEFAULT_TARGET_ROLES = ['Engineering Manager', 'Tech Lead', 'Senior Software Engineer'];
const GENERIC_DEPARTMENTS = new Set(['engineering', 'software engineering', 'technology', 'tech', 'r&d', 'product and engineering', 'engineering and product']);

export const quote = (s) => `"${String(s).replace(/"/g, '').trim()}"`;
const key = (q) => q.toLowerCase().replace(/\s+/g, ' ').trim();

/** Places to search in (city part of each non-remote location), at most 3. */
export function targetPlaces(targeting) {
  const out = [];
  for (const l of targeting?.locations || []) {
    if (l.kind === 'remote') continue;
    const city = String(l.name).split(',')[0].trim();
    if (city && !out.some((x) => x.toLowerCase() === city.toLowerCase())) out.push(city);
  }
  return out.slice(0, 3);
}

/** Team context: up to two teams, else one department that narrows the search (not plain "Engineering"). */
export function targetContexts(targeting) {
  const teams = (targeting?.teams || []).slice(0, 2);
  if (teams.length) return teams;
  return (targeting?.departments || []).filter((d) => !GENERIC_DEPARTMENTS.has(d.toLowerCase())).slice(0, 1);
}

/** The location term for filter mode ('' otherwise). */
export function placeTerm(targeting) {
  if (targeting?.location_mode !== 'filter') return '';
  const places = targetPlaces(targeting);
  if (!places.length) return '';
  return places.length === 1 ? quote(places[0]) : `(${places.map(quote).join(' OR ')})`;
}

export function dedupeQueries(qs) {
  const seen = new Set();
  return qs.filter((q) => {
    const k = key(q);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** LinkedIn (search-snippet) queries from the targeting. */
export function linkedinTargetedQueries(company, targeting) {
  const c = quote(company.name);
  const roles = targeting.roles?.length ? targeting.roles : DEFAULT_TARGET_ROLES;
  const contexts = targetContexts(targeting);
  const loc = placeTerm(targeting);
  const places = targetPlaces(targeting);
  const Q = (role, ...extra) => ['site:linkedin.com/in', quote(role), c, ...extra.filter(Boolean)].join(' ');
  const qs = [];
  const scoped = roles.slice(0, contexts.length > 1 ? 2 : 3);
  for (const ctx of contexts) for (const role of scoped) qs.push(Q(role, quote(ctx), loc));
  if (targeting.include?.recruiters) qs.push(Q('Technical Recruiter', loc));
  if (targeting.location_mode === 'signal') for (const p of places.slice(0, 2)) qs.push(Q(roles[0], contexts[0] ? quote(contexts[0]) : '', quote(p)));
  for (const role of roles) qs.push(Q(role, loc));
  if (targeting.include?.executives) qs.push(Q('CTO', loc));
  if (targeting.include?.hr_generalists) qs.push(Q('HR Business Partner', loc));
  return dedupeQueries(qs);
}
