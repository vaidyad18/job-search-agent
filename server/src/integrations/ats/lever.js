import { fetchJson } from '../../utils/http.js';
import { htmlToText } from '../../services/jobs/text.js';

// jobs.lever.co/{company}/{uuid}[/apply]  (also jobs.eu.lever.co)
export function match(url) {
  const u = new URL(url);
  if (!/^jobs\.(eu\.)?lever\.co$/.test(u.hostname)) return null;
  const m = u.pathname.match(/^\/([^/]+)\/([0-9a-f-]{36})/i);
  return m ? { company: m[1], postingId: m[2], eu: u.hostname.includes('.eu.') } : null;
}

export async function fetchJob({ company, postingId, eu }) {
  const host = eu ? 'api.eu.lever.co' : 'api.lever.co';
  const p = await fetchJson(`https://${host}/v0/postings/${encodeURIComponent(company)}/${encodeURIComponent(postingId)}`);
  if (!p) return null;
  const lists = (p.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join('\n\n');
  const commitment = (p.categories?.commitment || '').toLowerCase();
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
    raw: { company, id: p.id },
  };
}
