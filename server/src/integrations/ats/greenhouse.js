import { fetchJson } from '../../utils/http.js';
import { htmlToText, decodeEntities } from '../../services/jobs/text.js';

export const API_HOSTS = ['boards-api.greenhouse.io'];

// boards.greenhouse.io/{token}/jobs/{id}  |  job-boards.greenhouse.io/{token}/jobs/{id}  |  boards.greenhouse.io/embed/job_app?for={token}&token={id}
export function match(url) {
  const u = new URL(url);
  if (!/(^|\.)greenhouse\.io$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/([^/]+)\/jobs\/(\d+)/);
  if (m) return { board: m[1], jobId: m[2] };
  if (u.searchParams.get('for') && u.searchParams.get('token')) return { board: u.searchParams.get('for'), jobId: u.searchParams.get('token') };
  return null;
}

const boardApi = (board) => `https://${API_HOSTS[0]}/v1/boards/${encodeURIComponent(board)}`;
const validDate = (v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/** One Greenhouse job-board job → the app's normalized job. Only fields the API returned are filled. */
export function normalize(job, { board, companyName = null } = {}) {
  const html = decodeEntities(job.content || '');
  return {
    source_type: 'greenhouse',
    ats_job_id: String(job.id),
    title: job.title,
    company_name: job.company_name || companyName || null,
    location: job.location?.name || null,
    department: job.departments?.map((d) => d.name).join(', ') || null,
    description: htmlToText(html),
    job_url: job.absolute_url,
    application_url: job.absolute_url,
    posted_at: validDate(job.first_published), // never updated_at: that is not when the job was posted
    raw: { board, id: job.id, updated_at: job.updated_at },
  };
}

export async function fetchJob({ board, jobId }) {
  const base = boardApi(board);
  const [job, boardInfo] = await Promise.all([fetchJson(`${base}/jobs/${encodeURIComponent(jobId)}?content=true`), fetchJson(base).catch(() => null)]);
  if (!job) return null;
  const { posted_at: _posted, ...out } = normalize(job, { board, companyName: boardInfo?.name });
  return out;
}

/** Every open job on a public board (official Job Board API, no key). null if the board does not exist. */
export async function listJobs({ board }, opts = {}) {
  const body = await fetchJson(`${boardApi(board)}/jobs?content=true`, { allowedHosts: API_HOSTS, ...opts });
  if (body === null) return null;
  if (!body || !Array.isArray(body.jobs)) throw new Error('Unexpected response from Greenhouse (no "jobs" list)');
  return body.jobs;
}
