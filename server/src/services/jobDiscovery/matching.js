/**
 * Transparent preference matching for discovered jobs.
 *
 * Rules (each one only applies when the user set that preference):
 *  - Titles / keywords: at least one must appear in the title (or, failing that, the description).
 *  - Locations: the job's location must contain one of them. A remote job also passes when the user accepts remote work.
 *  - Work mode, employment type: the job's value must be one of the accepted values.
 *  - Experience keywords: only ever add a reason; they never reject a job.
 * A field the posting does not provide is never a mismatch: it is listed in `unknown` and the job is kept.
 *
 * Returns { matched, reasons: string[], unknown: string[], mismatch: string|null }.
 */
const WORK_MODE = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };
const EMPLOYMENT = { full_time: 'Full-time', part_time: 'Part-time', contract: 'Contract', internship: 'Internship', temporary: 'Temporary', other: 'Other' };

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole-word-ish, case-insensitive phrase match ("go" does not match "google"; "c++" and "node.js" still work). */
export function containsPhrase(text, phrase) {
  const p = norm(phrase);
  if (!p) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRe(p)}($|[^a-z0-9])`, 'i').test(norm(text));
}

export function matchJob(job, prefs = {}) {
  const reasons = [];
  const unknown = [];
  const reject = (mismatch) => ({ matched: false, reasons, unknown, mismatch });

  const keywords = prefs.keywords || [];
  if (keywords.length) {
    const inTitle = keywords.find((k) => containsPhrase(job.title, k));
    const inDesc = !inTitle && job.description ? keywords.find((k) => containsPhrase(job.description, k)) : null;
    if (inTitle) reasons.push(`Title matches “${inTitle}”`);
    else if (inDesc) reasons.push(`Description mentions “${inDesc}”`);
    else if (!job.title && !job.description) unknown.push('title');
    else return reject(`None of your titles or keywords appear in “${job.title || 'this job'}”`);
  }

  const workModes = prefs.workplace_types || [];
  const remoteOk = workModes.includes('remote');
  const locations = prefs.locations || [];
  if (locations.length) {
    if (!job.location) unknown.push('location');
    else {
      const hit = locations.find((l) => containsPhrase(job.location, l));
      if (hit) reasons.push(`Location matches “${hit}”`);
      else if (remoteOk && (job.workplace_type === 'remote' || containsPhrase(job.location, 'remote'))) reasons.push('Remote role (you accept remote work)');
      else return reject(`Location “${job.location}” is not one of your locations`);
    }
  }

  if (workModes.length) {
    if (!job.workplace_type) unknown.push('work mode');
    else if (workModes.includes(job.workplace_type)) reasons.push(`${WORK_MODE[job.workplace_type]} work`);
    else return reject(`${WORK_MODE[job.workplace_type] || job.workplace_type} work is not one of your work modes`);
  }

  const types = prefs.employment_types || [];
  if (types.length) {
    if (!job.employment_type) unknown.push('employment type');
    else if (types.includes(job.employment_type)) reasons.push(`${EMPLOYMENT[job.employment_type] || job.employment_type}`);
    else return reject(`${EMPLOYMENT[job.employment_type] || job.employment_type} is not one of your employment types`);
  }

  for (const k of prefs.experience_keywords || []) {
    if (containsPhrase(job.title, k) || containsPhrase(job.description, k)) reasons.push(`Mentions “${k}”`);
  }

  if (!reasons.length && !unknown.length) reasons.push('No discovery preferences set: every job is included');
  if (unknown.length) reasons.push(`Not stated in the posting: ${unknown.join(', ')}`);
  return { matched: true, reasons, unknown, mismatch: null };
}
