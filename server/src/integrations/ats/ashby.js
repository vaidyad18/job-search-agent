import { fetchJson } from '../../utils/http.js';
import { htmlToText } from '../../services/jobs/text.js';

export const API_HOSTS = ['api.ashbyhq.com'];

// jobs.ashbyhq.com/{org}/{uuid}[/application]
export function match(url) {
  const u = new URL(url);
  if (u.hostname !== 'jobs.ashbyhq.com') return null;
  const m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{36})/i);
  return m ? { org: decodeURIComponent(m[1]), jobId: m[2] } : null;
}

const boardApi = (org) => `https://${API_HOSTS[0]}/posting-api/job-board/${encodeURIComponent(org)}`;

/** One Ashby job-board job → the app's normalized job. Only fields the API returned are filled. */
export function normalize(job, { org } = {}) {
  const et = String(job.employmentType || '').toLowerCase();
  const published = job.publishedAt && !Number.isNaN(Date.parse(job.publishedAt)) ? new Date(job.publishedAt).toISOString() : null;
  return {
    source_type: 'ashby',
    ats_job_id: job.id,
    title: job.title,
    company_name: null, // not included in the public job-board API
    company_slug: org,
    location: [job.location, ...(job.secondaryLocations || []).map((l) => l.location)].filter(Boolean).join(', ') || null,
    department: [job.department, job.team].filter(Boolean).join(' / ') || null,
    employment_type: { fulltime: 'full_time', parttime: 'part_time', intern: 'internship', contract: 'contract', temporary: 'temporary' }[et] || null,
    workplace_type: job.isRemote ? 'remote' : { hybrid: 'hybrid', onsite: 'onsite', remote: 'remote' }[String(job.workplaceType || '').toLowerCase()] || null,
    description: job.descriptionPlain || htmlToText(job.descriptionHtml || ''),
    job_url: job.jobUrl,
    application_url: job.applyUrl || job.jobUrl,
    posted_at: published,
    raw: { org, id: job.id, publishedAt: job.publishedAt },
  };
}

export async function fetchJob({ org, jobId }) {
  const board = await fetchJson(boardApi(org));
  const job = board?.jobs?.find((j) => j.id === jobId);
  if (!job) return null;
  const { posted_at: _posted, ...out } = normalize(job, { org });
  return out;
}

/** Every listed job of a public Ashby board (official Posting API, no key). null if the board does not exist. */
export async function listJobs({ org }, opts = {}) {
  const body = await fetchJson(boardApi(org), { allowedHosts: API_HOSTS, ...opts });
  if (body === null) return null;
  if (!body || !Array.isArray(body.jobs)) throw new Error('Unexpected response from Ashby (no "jobs" list)');
  return body.jobs.filter((j) => j.isListed !== false);
}
