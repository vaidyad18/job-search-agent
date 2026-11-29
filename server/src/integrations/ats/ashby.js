import { fetchJson } from '../../utils/http.js';
import { htmlToText } from '../../services/jobs/text.js';

// jobs.ashbyhq.com/{org}/{uuid}[/application]
export function match(url) {
  const u = new URL(url);
  if (u.hostname !== 'jobs.ashbyhq.com') return null;
  const m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{36})/i);
  return m ? { org: decodeURIComponent(m[1]), jobId: m[2] } : null;
}

export async function fetchJob({ org, jobId }) {
  const board = await fetchJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(org)}`);
  const job = board?.jobs?.find((j) => j.id === jobId);
  if (!job) return null;
  const et = String(job.employmentType || '').toLowerCase();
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
    raw: { org, id: job.id, publishedAt: job.publishedAt },
  };
}
