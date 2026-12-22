import { fetchJson } from '../../utils/http.js';
import { htmlToText } from '../../services/jobs/text.js';
import { AppError } from '../../utils/errors.js';

/**
 * Oracle Recruiting Cloud (Oracle Fusion HCM "Candidate Experience") job pages.
 *
 * Public job detail pages look like
 *   https://{tenant}.fa.{dc}.oraclecloud.com/hcmUI/CandidateExperience/{lang}/sites/{siteNumber}/job/{jobId}[/apply][?…]
 *   https://{tenant}…/hcmUI/CandidateExperience/{lang}/sites/{siteNumber}/requisitions/preview/{jobId}
 * The page itself is a JavaScript app; the data it renders comes from the public, unauthenticated REST resource
 *   /hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?finder=ById;Id="{jobId}",siteNumber={siteNumber}
 * which is what the Candidate Experience page calls for anonymous visitors. We only read the External* (public) fields —
 * never Internal* fields, which some tenants fill with content meant for internal applicants only.
 */

const HOST_RE = /(^|\.)oraclecloud\.com$/i;
const SITE_RE = /^[A-Za-z0-9_]{1,40}$/;
const ID_RE = /^\d{1,20}$/;
const LANG_RE = /^[a-z]{2}(?:[-_][A-Za-z]{2,4})?$/;

export function isOracleHost(hostname) {
  return HOST_RE.test(String(hostname || ''));
}

export function match(url) {
  const u = new URL(url);
  if (!['https:', 'http:'].includes(u.protocol) || !isOracleHost(u.hostname)) return null;
  const m = u.pathname.match(/^\/hcmUI\/CandidateExperience\/([^/]+)\/sites\/([^/]+)\/(?:job|requisitions\/preview)\/([^/?#]+)/i);
  if (!m) return null;
  const [, lang, siteNumber, jobId] = m.map(decodeURIComponent);
  if (!SITE_RE.test(siteNumber) || !ID_RE.test(jobId)) return null;
  return { host: u.hostname.toLowerCase(), siteNumber, jobId, lang: LANG_RE.test(lang) ? lang : 'en' };
}

export function requisitionApiUrl({ host, siteNumber, jobId }) {
  if (!isOracleHost(host) || !SITE_RE.test(siteNumber) || !ID_RE.test(jobId)) throw new AppError(400, 'Invalid Oracle HCM job reference', { code: 'INVALID_URL' });
  const finder = `ById;Id="${jobId}",siteNumber=${siteNumber}`;
  return `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=${encodeURIComponent(finder)}`;
}

export function jobPageUrl({ host, siteNumber, jobId, lang = 'en' }) {
  return `https://${host}/hcmUI/CandidateExperience/${lang}/sites/${siteNumber}/job/${jobId}`;
}

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const toText = (v) => (str(v) ? htmlToText(v.replace(/\r\n?/g, '\n')) : '');
const lines = (text) =>
  text
    .split('\n')
    .map((l) => l.replace(/^•\s*/, '').trim())
    .filter((l) => l.length >= 3 && l.length <= 1000)
    .slice(0, 40);

function employmentType(item) {
  const s = [item.JobSchedule, item.WorkerType, item.ContractType, item.JobType].filter((x) => typeof x === 'string').join(' ').toLowerCase();
  if (!s) return null;
  if (/\bintern/.test(s)) return 'internship';
  if (/contract/.test(s)) return 'contract';
  if (/temp/.test(s)) return 'temporary';
  if (/part/.test(s)) return 'part_time';
  if (/full/.test(s)) return 'full_time';
  return null; // unknown wording → leave it for the user rather than guess
}

function workplaceType(item) {
  const code = String(item.WorkplaceTypeCode || '').toUpperCase();
  if (code === 'ORA_REMOTE') return 'remote';
  if (code === 'ORA_HYBRID') return 'hybrid';
  if (code === 'ORA_ON_SITE') return 'onsite';
  return null;
}

function location(item) {
  const all = [str(item.PrimaryLocation), ...[].concat(item.secondaryLocations || []).map((l) => str(l?.Name) || str(l?.LocationName))].filter(Boolean);
  return [...new Set(all)].join(' | ') || null;
}

/** Oracle requisition item → the normalized shape every ATS adapter returns. Missing fields stay null. */
export function normalizeRequisition(item, ref) {
  const descText = toText(item.ExternalDescriptionStr);
  const respText = toText(item.ExternalResponsibilitiesStr);
  const qualText = toText(item.ExternalQualificationsStr);
  // Some tenants copy the same text into both fields — don't present qualifications as responsibilities.
  const respDistinct = respText && respText !== qualText && !descText.includes(respText) ? respText : '';
  const qualDistinct = qualText && !descText.includes(qualText) ? qualText : '';
  const description = [descText, respDistinct && `Responsibilities:\n${respDistinct}`, qualDistinct && `Qualifications:\n${qualDistinct}`].filter(Boolean).join('\n\n');
  return {
    source_type: 'oracle_hcm',
    ats_job_id: String(item.Id),
    title: str(item.Title),
    company_name: null, // the public requisition API does not name the employer
    company_slug: null,
    location: location(item),
    department: str(item.Department) || str(item.Organization),
    employment_type: employmentType(item),
    workplace_type: workplaceType(item),
    description,
    responsibilities_hint: respDistinct ? lines(respDistinct) : [],
    qualifications_hint: qualText ? lines(qualText) : [],
    job_url: jobPageUrl(ref),
    application_url: jobPageUrl(ref),
    raw: {
      ats: 'oracle_hcm',
      host: ref.host,
      siteNumber: ref.siteNumber,
      id: String(item.Id),
      category: str(item.Category),
      job_schedule: str(item.JobSchedule),
      workplace: str(item.WorkplaceType),
      postedAt: str(item.ExternalPostedStartDate),
      postedUntil: str(item.ExternalPostedEndDate),
    },
  };
}

/**
 * Fetch one requisition through the SSRF-guarded JSON helper. Returns null when the job does not exist (or is no longer
 * posted on that site); throws FETCH_FAILED on network errors, non-JSON or unexpected payloads.
 */
export async function fetchJob(ref) {
  const data = await fetchJson(requisitionApiUrl(ref));
  if (data === null) return null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) throw new AppError(422, 'Oracle HCM returned an unexpected response', { code: 'FETCH_FAILED' });
  const item = data.items.find((i) => i && String(i.Id) === String(ref.jobId));
  if (!item || !str(item.Title)) return null;
  return normalizeRequisition(item, ref);
}

/**
 * A career page that is not on oraclecloud.com (e.g. a DirectEmployers ".jobs" site) may link to an Oracle Candidate
 * Experience site and show the requisition number. Returns candidate {host, siteNumber, jobId} refs (at most `limit`),
 * built only from links and IDs the page itself contains.
 */
export function oracleRefsFromPage(html, requisitionId, limit = 3) {
  const id = String(requisitionId ?? '').trim();
  if (!ID_RE.test(id)) return [];
  const refs = new Map();
  const re = /https?:\/\/([a-z0-9.-]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/([A-Za-z_-]{2,8})\/sites\/([A-Za-z0-9_]{1,40})\b/gi;
  for (const m of String(html || '').matchAll(re)) {
    const ref = { host: m[1].toLowerCase(), lang: LANG_RE.test(m[2]) ? m[2] : 'en', siteNumber: m[3], jobId: id };
    const key = `${ref.host}|${ref.siteNumber}`;
    if (!refs.has(key)) refs.set(key, ref);
    if (refs.size >= limit) break;
  }
  return [...refs.values()];
}
