import { fetchJson } from '../../utils/http.js';
import { htmlToText } from '../../services/jobs/text.js';

export const API_HOSTS = ['api.lever.co', 'api.eu.lever.co'];

// jobs.lever.co/{company}/{uuid}[/apply]  (also jobs.eu.lever.co)
export function match(url) {
  const u = new URL(url);
  if (!/^jobs\.(eu\.)?lever\.co$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{36})/i);
  return m ? { company: m[1], postingId: m[2], eu: u.hostname.includes('.eu.') } : null;
}

const apiHost = (eu) => (eu ? API_HOSTS[1] : API_HOSTS[0]);

/** One Lever posting → the app's normalized job. Only fields the API returned are filled. */
export function normalize(p, { company } = {}) {
  const lists = (p.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join('\n\n');
  const commitment = (p.categories?.commitment || '').toLowerCase();
  const created = Number(p.createdAt);
  return {
    source_type: 'lever',
    ats_job_id: p.id,
    title: p.text,
    company_name: null, // Lever's API does not return the company's display name
    company_slug: company,
    location: p.categories?.location || p.categories?.allLocations?.join(', ') || null,
    department: [p.categories?.department, p.categories?.team].filter(Boolean).join(' / ') || null,
    employment_type: commitment.includes('intern') ? 'internship' : commitment.includes('contract') ? 'contract' : commitment.includes('part') ? 'part_time' : commitment.includes('full') ? 'full_time' : null,
    workplace_type: { remote: 'remote', hybrid: 'hybrid', 'on-site': 'onsite', onsite: 'onsite' }[String(p.workplaceType || '').toLowerCase()] || null,
    description: [p.descriptionPlain, lists, p.additionalPlain].filter(Boolean).join('\n\n').trim(),
    job_url: p.hostedUrl,
    application_url: p.applyUrl || p.hostedUrl,
    posted_at: Number.isFinite(created) && created > 0 ? new Date(created).toISOString() : null, // Lever: when the posting was created
    raw: { company, id: p.id },
  };
}

export async function fetchJob({ company, postingId, eu }) {
  const p = await fetchJson(`https://${apiHost(eu)}/v0/postings/${encodeURIComponent(company)}/${encodeURIComponent(postingId)}`);
  if (!p) return null;
  const { posted_at: _posted, ...out } = normalize(p, { company });
  return out;
}

/** Every published posting of a public Lever site (official Postings API, no key). null if the site does not exist. */
export async function listJobs({ company, eu }, opts = {}) {
  const body = await fetchJson(`https://${apiHost(eu)}/v0/postings/${encodeURIComponent(company)}?mode=json`, { allowedHosts: API_HOSTS, ...opts });
  if (body === null) return null;
  if (!Array.isArray(body)) throw new Error('Unexpected response from Lever (not a list of postings)');
  return body;
}
