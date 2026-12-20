const COMPANY_SUFFIXES = /\b(inc|incorporated|llc|ltd|limited|pvt|private|corp|corporation|co|gmbh|plc|technologies|technology)\b\.?/g;

export function normalizeCompanyName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.,()]/g, ' ')
    .replace(COMPANY_SUFFIXES, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePersonName(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Canonical URL for duplicate detection: lower-case host, no www, no query/hash, no trailing slash. */
export function normalizeUrl(raw, { keepQuery = false } = {}) {
  if (!raw) return null;
  try {
    const u = new URL(String(raw).trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    const query = keepQuery && u.search ? u.search : '';
    return `${host}${path}${query}`;
  } catch {
    return null;
  }
}

/**
 * Query parameters that identify one posting on a shared careers page, e.g. a Greenhouse board embedded on
 * https://stripe.com/jobs/search?gh_jid=123. They are kept in the job's canonical URL; everything else in the query
 * (utm_*, gh_src, lever-source…) is tracking and still dropped.
 */
const JOB_ID_PARAMS = new Set(['gh_jid', 'ashby_jid', 'jobid', 'job_id', 'jid', 'jk']);

/** Canonical job URL for duplicate detection: normalizeUrl plus any job-identifying query parameters (sorted). */
export function normalizeJobUrl(raw) {
  const base = normalizeUrl(raw);
  if (!base) return null;
  const u = new URL(String(raw).trim());
  const kept = [...u.searchParams].filter(([k, v]) => JOB_ID_PARAMS.has(k.toLowerCase()) && v.trim()).map(([k, v]) => [k.toLowerCase(), v.trim()]);
  if (!kept.length) return base;
  kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return `${base}?${new URLSearchParams(kept).toString()}`;
}

/** linkedin.com/in/<slug> only; returns null for anything that isn't a public profile URL. */
export function normalizeLinkedInProfile(raw) {
  const n = normalizeUrl(raw);
  if (!n) return null;
  const m = n.match(/^(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/]+)/);
  return m ? `linkedin.com/in/${decodeURIComponent(m[1]).toLowerCase()}` : null;
}

export function domainFromUrl(raw) {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export const normalizeEmail = (e) => (e ? String(e).trim().toLowerCase() : null);
