import { getDb } from '../db/connection.js';
import { APPLICATION_STATUSES } from '../db/enums.js';

const AFTER_SEND = ['sent', 'replied', 'no_response', 'unsuccessful'];
const OPEN_FU = ['pending', 'drafted', 'approved'];
const n = async (q) => Number((await q).n ?? 0);

/**
 * Filters: company_id, search (job title/company), application_status, outreach_status, channel, from, to (YYYY-MM-DD).
 * Job filters narrow everything; outreach filters narrow outreach-derived numbers; dates apply to the event's own date.
 */
export const dashboardRepository = {
  async summary(f = {}, db = getDb()) {
    const jobFiltered = !!(f.company_id || f.search || f.application_status);
    const jobIds = () => {
      const q = db('jobs as j').join('companies as c', 'c.id', 'j.company_id').leftJoin('applications as a', 'a.job_id', 'j.id').select('j.id');
      if (f.company_id) q.where('j.company_id', f.company_id);
      if (f.search) q.where((w) => w.whereILike('j.title', `%${f.search}%`).orWhereILike('c.name', `%${f.search}%`));
      if (f.application_status) q.where('a.status', f.application_status);
      return q;
    };
    const inRange = (q, col) => {
      if (f.from) q.whereRaw(`date(${col}, 'localtime') >= ?`, [f.from]);
      if (f.to) q.whereRaw(`date(${col}, 'localtime') <= ?`, [f.to]);
      return q;
    };
    const outreach = (alias = 'o') => {
      const q = db(`outreach as ${alias}`).whereIn(`${alias}.job_id`, jobIds());
      if (f.outreach_status) q.where(`${alias}.status`, f.outreach_status);
      if (f.channel) q.where(`${alias}.channel`, f.channel);
      return q;
    };
    const apps = () => db('applications as a').whereIn('a.job_id', jobIds());

    const [jobs, applications, applied, contacts, emailsSent, linkedinSent, replies, interviews, offers, followupsDue, recruitersContacted, pipelineRows, funnelRows] = await Promise.all([
      n(inRange(db('jobs as j').whereIn('j.id', jobIds()), 'j.created_at').count({ n: '*' }).first()),
      n(inRange(apps(), 'a.created_at').count({ n: '*' }).first()),
      n(inRange(apps().whereNot('a.status', 'saved'), 'coalesce(a.applied_at, a.updated_at)').count({ n: '*' }).first()),
      jobFiltered
        ? n(inRange(db('job_contacts as jc').join('contacts as k', 'k.id', 'jc.contact_id').whereIn('jc.job_id', jobIds()).whereNot('k.review_status', 'rejected'), 'k.created_at').countDistinct({ n: 'jc.contact_id' }).first())
        : n(inRange(db('contacts as k').whereNot('k.review_status', 'rejected'), 'k.created_at').count({ n: '*' }).first()),
      n(inRange(db('email_messages as e').where('e.status', 'sent').whereIn('e.outreach_id', outreach().select('o.id')), 'e.sent_at').count({ n: '*' }).first()),
      n(inRange(outreach().where('o.channel', 'linkedin').whereIn('o.status', AFTER_SEND), 'o.sent_at').count({ n: '*' }).first()),
      n(inRange(outreach().where('o.status', 'replied'), 'o.replied_at').count({ n: '*' }).first()),
      n(inRange(db('interviews as i').whereIn('i.application_id', apps().select('a.id')), 'i.scheduled_at').count({ n: '*' }).first()),
      n(inRange(apps().where('a.status', 'offer'), 'a.updated_at').count({ n: '*' }).first()),
      n(db('followups as fu').whereIn('fu.status', OPEN_FU).where('fu.due_date', '<=', db.raw("date('now','localtime')")).whereIn('fu.outreach_id', outreach().select('o.id')).count({ n: '*' }).first()),
      n(inRange(outreach().join('contacts as k', 'k.id', 'o.contact_id').whereIn('k.role_category', ['recruiter', 'talent_acquisition']).whereIn('o.status', AFTER_SEND), 'o.sent_at').countDistinct({ n: 'o.contact_id' }).first()),
      inRange(apps(), 'a.created_at').select('a.status').count({ n: '*' }).groupBy('a.status'),
      inRange(outreach(), 'o.created_at').select('o.status').count({ n: '*' }).groupBy('o.status'),
    ]);

    const byStatus = Object.fromEntries(pipelineRows.map((r) => [r.status, Number(r.n)]));
    const out = Object.fromEntries(funnelRows.map((r) => [r.status, Number(r.n)]));
    const sum = (keys) => keys.reduce((a, k) => a + (out[k] || 0), 0);
    return {
      stats: { jobs, applications, applied, contacts, emailsSent, linkedinSent, replies, interviews, offers, followupsDue, recruitersContacted },
      pipeline: APPLICATION_STATUSES.map((s) => ({ status: s, count: byStatus[s] || 0 })),
      funnel: [
        { stage: 'drafted', count: sum(['draft', 'approved', ...AFTER_SEND]) },
        { stage: 'approved', count: sum(['approved', ...AFTER_SEND]) },
        { stage: 'sent', count: sum(AFTER_SEND) },
        { stage: 'replied', count: out.replied || 0 },
      ],
    };
  },

  dueFollowups: (limit = 6, db = getDb()) =>
    db('followups as f')
      .join('outreach as o', 'o.id', 'f.outreach_id')
      .join('contacts as k', 'k.id', 'o.contact_id')
      .join('jobs as j', 'j.id', 'o.job_id')
      .join('companies as c', 'c.id', 'j.company_id')
      .select('f.id', 'f.due_date', 'f.status', 'f.sequence_no', 'o.channel', 'k.full_name as contact_name', 'j.title as job_title', 'c.name as company_name')
      .whereIn('f.status', OPEN_FU)
      .where('f.due_date', '<=', db.raw("date('now','localtime','+3 days')"))
      .orderBy('f.due_date')
      .limit(limit),

  upcomingInterviews: (limit = 5, db = getDb()) =>
    db('interviews as i')
      .join('applications as a', 'a.id', 'i.application_id')
      .join('jobs as j', 'j.id', 'a.job_id')
      .join('companies as c', 'c.id', 'j.company_id')
      .select('i.id', 'i.scheduled_at', 'i.round', 'j.id as job_id', 'j.title as job_title', 'c.name as company_name')
      .where('i.scheduled_at', '>=', db.raw("strftime('%Y-%m-%dT%H:%M', 'now', 'localtime')"))
      .orderBy('i.scheduled_at')
      .limit(limit),
};
