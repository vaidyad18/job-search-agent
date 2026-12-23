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
      // Tracked jobs only: untracked Job Feed entries (inbox, dismissed) are not counted as pipeline jobs.
      n(inRange(db('jobs as j').whereIn('j.id', jobIds()).whereExists(db('applications as ta').whereRaw('ta.job_id = j.id')), 'j.created_at').count({ n: '*' }).first()),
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
      // M8.2: due = overdue or due before the end of today in your time zone (same rule as the follow-ups badge); rejected people are left out.
      n(db('followups as fu').join('outreach as fo', 'fo.id', 'fu.outreach_id').join('contacts as fk', 'fk.id', 'fo.contact_id').whereNot('fk.review_status', 'rejected').whereIn('fu.status', OPEN_FU).where('fu.due_at', '<', f.dueBefore ?? db.raw("datetime('now', 'localtime', 'start of day', '+1 day', 'utc')")).whereIn('fu.outreach_id', outreach().select('o.id')).count({ n: '*' }).first()),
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

  /**
   * One row per job with its referral progress, counted from stored rows only: people linked (excluding rejected),
   * email drafts waiting, emails sent (email_messages with status "sent", follow-ups included), replies recorded,
   * open follow-ups due today or earlier, and the latest activity.
   */
  async jobsOverview(db = getDb()) {
    const today = db.raw("date('now','localtime')");
    const rows = await db('jobs as j')
      .join('companies as c', 'c.id', 'j.company_id')
      // Tracked jobs, plus any job with outreach (so no outreach is ever hidden); untracked Job Feed entries are not listed.
      .where((w) => w.whereExists(db('applications as ta').whereRaw('ta.job_id = j.id')).orWhereExists(db('outreach as to2').whereRaw('to2.job_id = j.id')))
      .select(
        'j.id',
        'j.title',
        'j.location',
        'j.job_url',
        'j.created_at',
        'c.name as company_name',
        db('job_contacts as jc').join('contacts as k', 'k.id', 'jc.contact_id').whereRaw('jc.job_id = j.id').whereNot('k.review_status', 'rejected').count('*').as('people'),
        db('outreach as o').whereRaw('o.job_id = j.id').where('o.channel', 'email').whereIn('o.status', ['draft', 'approved']).count('*').as('drafts'),
        db('email_messages as e').join('outreach as o', 'o.id', 'e.outreach_id').whereRaw('o.job_id = j.id').where('e.status', 'sent').count('*').as('emails_sent'),
        db('outreach as o').whereRaw('o.job_id = j.id').where('o.status', 'replied').count('*').as('replies'),
        db('followups as f').join('outreach as o', 'o.id', 'f.outreach_id').whereRaw('o.job_id = j.id').whereIn('f.status', OPEN_FU).where('f.due_date', '<=', today).count('*').as('followups_due'),
        db('outreach as o').whereRaw('o.job_id = j.id').max('o.updated_at').as('last_outreach_at')
      )
      .orderBy('j.created_at', 'desc')
      .orderBy('j.id', 'desc');
    return rows.map((r) => ({
      ...r,
      people: Number(r.people),
      drafts: Number(r.drafts),
      emails_sent: Number(r.emails_sent),
      replies: Number(r.replies),
      followups_due: Number(r.followups_due),
      last_activity_at: [r.created_at, r.last_outreach_at].filter(Boolean).sort().at(-1),
    }));
  },

  /**
   * Email outreach with the outcome of its first send (latest email_messages row without a follow-up): "sent",
   * "failed" (definitely not sent) or "sending" (outcome unknown — never retried automatically), plus the next open follow-up.
   */
  async emailOutreach(db = getDb()) {
    const lastSend = (col) =>
      db('email_messages as e').whereRaw('e.outreach_id = o.id').whereNull('e.followup_id').orderBy('e.id', 'desc').limit(1).select(col);
    const rows = await db('outreach as o')
      .join('jobs as j', 'j.id', 'o.job_id')
      .join('companies as c', 'c.id', 'j.company_id')
      .join('contacts as k', 'k.id', 'o.contact_id')
      .where('o.channel', 'email')
      .select(
        'o.id',
        'o.job_id',
        'o.contact_id',
        'o.status',
        'o.subject',
        'o.sent_at',
        'o.replied_at',
        'o.updated_at',
        'j.title as job_title',
        'c.name as company_name',
        'k.full_name as contact_name',
        'k.designation as contact_designation',
        'k.email as contact_email',
        lastSend('e.id').as('last_email_id'),
        lastSend('e.status').as('last_send_status'),
        lastSend('e.error').as('last_send_error'),
        db.raw("(SELECT e.gmail_thread_id FROM email_messages e WHERE e.outreach_id = o.id AND e.status = 'sent' AND e.gmail_thread_id IS NOT NULL ORDER BY e.id LIMIT 1) AS gmail_thread_id"),
        db('followups as f').whereRaw('f.outreach_id = o.id').whereIn('f.status', OPEN_FU).min('f.due_date').as('next_followup_due'),
        db('followups as f').whereRaw('f.outreach_id = o.id').whereIn('f.status', ['sent']).count('*').as('followups_sent')
      )
      .orderBy('o.updated_at', 'desc')
      .orderBy('o.id', 'desc');
    return rows.map((r) => ({ ...r, followups_sent: Number(r.followups_sent) }));
  },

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
