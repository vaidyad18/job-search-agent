import { fetchJson } from '../../utils/http.js';
import { htmlToText, decodeEntities } from '../../services/jobs/text.js';

// boards.greenhouse.io/{token}/jobs/{id}  |  job-boards.greenhouse.io/{token}/jobs/{id}  |  boards.greenhouse.io/embed/job_app?for={token}&token={id}
export function match(url) {
  const u = new URL(url);
  if (!/(^|\.)greenhouse\.io$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/([^/]+)\/jobs\/(\d+)/);
  if (m) return { board: m[1], jobId: m[2] };
  if (u.searchParams.get('for') && u.searchParams.get('token')) return { board: u.searchParams.get('for'), jobId: u.searchParams.get('token') };
  return null;
}

export async function fetchJob({ board, jobId }) {
  const base = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}`;
  const [job, boardInfo] = await Promise.all([fetchJson(`${base}/jobs/${encodeURIComponent(jobId)}?content=true`), fetchJson(base).catch(() => null)]);
  if (!job) return null;
  const html = decodeEntities(job.content || '');
  return {
    source_type: 'greenhouse',
    ats_job_id: String(job.id),
    title: job.title,
    company_name: job.company_name || boardInfo?.name || null,
    location: job.location?.name || null,
    department: job.departments?.map((d) => d.name).join(', ') || null,
    description: htmlToText(html),
    job_url: job.absolute_url,
    application_url: job.absolute_url,
    raw: { board, id: job.id, updated_at: job.updated_at },
  };
}
