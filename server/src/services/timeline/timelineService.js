import { getDb } from '../../db/connection.js';
import { timelineRepository } from '../../repositories/timelineRepository.js';
import { encodeCursor } from '../../schemas/timeline.js';
import { notFound } from '../../utils/errors.js';
import { describe, cleanNote, SOURCE_PREFIX } from './interactionTypes.js';

/** SQLite CURRENT_TIMESTAMP ("YYYY-MM-DD HH:MM:SS", UTC) → ISO 8601. */
const iso = (t) => (typeof t === 'string' && !t.includes('T') ? `${t.replace(' ', 'T')}Z` : t);

/** The only fields a timeline entry ever has (allowlist; rows are never serialized directly). */
function toItem(row) {
  const d = describe(row);
  if (!d) return null;
  return {
    id: `${SOURCE_PREFIX[row.src]}-${row.src_id}`,
    type: d.type,
    label: d.label,
    occurred_at: iso(row.occurred_at),
    channel: row.channel ?? null,
    outcome: d.outcome,
    job: { id: row.job_id, title: row.job_title, company: row.company_name },
    campaign_id: row.campaign_id ?? null,
    outreach_id: row.outreach_id ?? null,
    contact_id: row.contact_id,
    note: cleanNote(row.note),
  };
}

async function page(filter, { cursor, limit }) {
  const rows = await timelineRepository.page(filter, { after: cursor ?? null, limit: limit + 1 });
  const more = rows.length > limit;
  const shown = more ? rows.slice(0, limit) : rows;
  const last = shown.at(-1);
  return {
    items: shown.map(toItem).filter(Boolean),
    next_cursor: more && last ? encodeCursor({ t: last.occurred_at, r: last.rnk, s: last.src, i: last.src_id }) : null,
  };
}

const exists = async (table, id) => !!(await getDb()(table).where({ id }).first('id'));

export const timelineService = {
  /** A contact's outreach history across jobs (or one job), with a per-job summary of where things stand. */
  async forContact(contactId, { job_id, cursor, limit }) {
    if (!(await exists('contacts', contactId))) throw notFound('Contact');
    if (job_id && !(await exists('jobs', job_id))) throw notFound('Job');
    const result = await page({ contactId, jobId: job_id }, { cursor, limit });
    return { contact_id: contactId, summary: await this.summary(contactId), ...result };
  },

  /** Per job: the current status on each channel, the campaign state, and the last interaction. */
  async summary(contactId) {
    const { outreach, campaigns } = await timelineRepository.contactJobs(contactId);
    const jobs = new Map();
    const job = (r) => {
      if (!jobs.has(r.job_id)) jobs.set(r.job_id, { job: { id: r.job_id, title: r.job_title, company: r.company_name }, channels: {}, campaign_id: null, campaign_state: null, last_interaction: null });
      return jobs.get(r.job_id);
    };
    for (const o of outreach) job(o).channels[o.channel] = o.status;
    for (const c of campaigns) Object.assign(job(c), { campaign_id: c.campaign_id, campaign_state: c.state });
    for (const s of jobs.values()) {
      const [last] = (await page({ contactId, jobId: s.job.id }, { limit: 1 })).items;
      s.last_interaction = last ? { type: last.type, label: last.label, occurred_at: last.occurred_at, channel: last.channel, outcome: last.outcome } : null;
    }
    return [...jobs.values()].sort((a, b) => String(b.last_interaction?.occurred_at ?? '').localeCompare(String(a.last_interaction?.occurred_at ?? '')));
  },

  async forJob(jobId, { contact_id, cursor, limit }) {
    if (!(await exists('jobs', jobId))) throw notFound('Job');
    if (contact_id && !(await exists('contacts', contact_id))) throw notFound('Contact');
    return { job_id: jobId, ...(await page({ jobId, contactId: contact_id }, { cursor, limit })) };
  },

  /** A job's campaign: its contacts' outreach and the campaign's own events. No campaign yet: an empty history. */
  async forCampaign(jobId, { cursor, limit }) {
    if (!(await exists('jobs', jobId))) throw notFound('Job');
    const campaign = await getDb()('campaigns').where({ job_id: jobId }).first('id');
    if (!campaign) return { job_id: jobId, campaign_id: null, items: [], next_cursor: null };
    return { job_id: jobId, campaign_id: campaign.id, ...(await page({ jobId, campaignId: campaign.id }, { cursor, limit })) };
  },
};
