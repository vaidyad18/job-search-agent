import { getDb } from '../db/connection.js';
import { OUTREACH_EVENT_RANK } from '../services/timeline/interactionTypes.js';

// "Last interaction": what happened with the person (drafts, sends, replies, outcomes), not your follow-up housekeeping.
const INTERACTION_EVENTS = Object.keys(OUTREACH_EVENT_RANK).filter((k) => !['followup_scheduled', 'followup_skipped', 'followup_reopened'].includes(k));

const OPEN_STATUSES = ['pending', 'drafted', 'approved'];

function baseQuery(db) {
  return db('followups as f')
    .join('outreach as o', 'o.id', 'f.outreach_id')
    .join('jobs as j', 'j.id', 'o.job_id')
    .join('companies as c', 'c.id', 'j.company_id')
    .join('contacts as k', 'k.id', 'o.contact_id')
    .select('f.*', 'o.channel', 'o.status as outreach_status', 'o.subject as outreach_subject', 'o.job_id', 'o.contact_id', 'j.title as job_title', 'c.name as company_name', 'k.full_name as contact_name', 'k.linkedin_url as contact_linkedin_url');
}

export const followupRepository = {
  findById: (id, db = getDb()) => baseQuery(db).where('f.id', id).first(),
  forOutreach: (outreachId, db = getDb()) => db('followups').where({ outreach_id: outreachId }).orderBy('sequence_no'),
  list({ status, due, channel } = {}, db = getDb()) {
    const q = baseQuery(db).orderBy('f.due_date').orderBy('f.id');
    if (status) q.whereIn('f.status', [].concat(status));
    if (channel) q.where('o.channel', channel);
    if (due === 'overdue') q.where('f.due_date', '<', db.raw("date('now','localtime')"));
    if (due === 'today') q.where('f.due_date', '<=', db.raw("date('now','localtime')"));
    if (due === 'upcoming') q.where('f.due_date', '>', db.raw("date('now','localtime')"));
    return q;
  },
  async nextSequence(outreachId, db = getDb()) {
    const r = await db('followups').where({ outreach_id: outreachId }).max({ m: 'sequence_no' }).first();
    return (r?.m ?? 0) + 1;
  },
  /** Every follow-up row has both `due_at` (UTC) and `due_date`: a caller that gives only a date gets 09:00 that day (server time). */
  async create(row, db = getDb()) {
    const full = { ...row };
    if (!full.due_at && full.due_date) full.due_at = db.raw("datetime(? || ' 09:00:00', 'utc')", [full.due_date]);
    if (!full.due_date && full.due_at) full.due_date = db.raw("date(?, 'localtime')", [full.due_at]);
    const [id] = await db('followups').insert(full);
    return id;
  },
  update: (id, data, db = getDb()) => db('followups').where({ id }).update({ ...data, updated_at: db.fn.now() }),
  /**
   * M8.2 sections (open follow-ups by due time; done ones by when they were finished), with keyset paging.
   * `bounds` = { now, tomorrowStart } in UTC for your time zone. Returns only listed fields: never a body or subject.
   */
  async section({ section, bounds, contactId, jobId, channel, after = null, limit = 25 }, db = getDb()) {
    const lastTouch = `(SELECT MAX(t) FROM (SELECT created_at AS t FROM email_messages WHERE outreach_id = o.id
      UNION ALL SELECT created_at FROM outreach_events WHERE outreach_id = o.id AND event_type IN (${INTERACTION_EVENTS.map((k) => `'${k}'`).join(', ')})))`;
    const q = db('followups as f')
      .join('outreach as o', 'o.id', 'f.outreach_id')
      .join('jobs as j', 'j.id', 'o.job_id')
      .join('companies as c', 'c.id', 'j.company_id')
      .join('contacts as k', 'k.id', 'o.contact_id')
      .select(
        'f.id', 'f.outreach_id', 'f.sequence_no', 'f.kind', 'f.status', 'f.due_at', 'f.due_date', 'f.completed_at', 'f.skip_reason',
        'o.channel', 'o.status as outreach_status', 'o.replied_at', 'o.job_id', 'o.contact_id', 'j.title as job_title', 'c.name as company_name',
        'k.full_name as contact_name', 'k.review_status as contact_review_status',
        db.raw(`${lastTouch} AS last_interaction_at`),
        db.raw("COALESCE(f.completed_at, f.updated_at) AS done_at")
      );
    if (contactId) q.where('o.contact_id', contactId);
    if (jobId) q.where('o.job_id', jobId);
    if (channel) q.where('o.channel', channel);
    const open = ['overdue', 'today', 'upcoming', 'open'].includes(section);
    if (open) {
      q.whereIn('f.status', OPEN_STATUSES);
      // Reminders leave out people you rejected; their follow-ups still show on the contact page ("open").
      if (section !== 'open') q.whereNot('k.review_status', 'rejected');
      if (section === 'overdue') q.where('f.due_at', '<', bounds.now);
      if (section === 'today') q.where('f.due_at', '>=', bounds.now).where('f.due_at', '<', bounds.tomorrowStart);
      if (section === 'upcoming') q.where('f.due_at', '>=', bounds.tomorrowStart);
      if (after) q.where((w) => w.where('f.due_at', '>', after.k).orWhere((x) => x.where('f.due_at', after.k).where('f.id', '>', after.i)));
      q.orderBy('f.due_at', 'asc').orderBy('f.id', 'asc');
    } else {
      q.whereIn('f.status', section === 'skipped' ? ['skipped'] : ['sent', 'completed']);
      const done = db.raw('COALESCE(f.completed_at, f.updated_at)');
      if (after) q.where((w) => w.where(done, '<', after.k).orWhere((x) => x.where(done, after.k).where('f.id', '<', after.i)));
      q.orderByRaw('COALESCE(f.completed_at, f.updated_at) DESC').orderBy('f.id', 'desc');
    }
    return q.limit(limit);
  },

  /** Counts for each section (reminders leave out rejected people). */
  async sectionCounts({ bounds, contactId, jobId }, db = getDb()) {
    const base = () => {
      const q = db('followups as f').join('outreach as o', 'o.id', 'f.outreach_id').join('contacts as k', 'k.id', 'o.contact_id');
      if (contactId) q.where('o.contact_id', contactId);
      if (jobId) q.where('o.job_id', jobId);
      return q;
    };
    const n = async (q) => Number((await q.count({ n: '*' }).first()).n);
    const open = () => base().whereIn('f.status', OPEN_STATUSES).whereNot('k.review_status', 'rejected');
    const [overdue, today, upcoming, completed, skipped] = await Promise.all([
      n(open().where('f.due_at', '<', bounds.now)),
      n(open().where('f.due_at', '>=', bounds.now).where('f.due_at', '<', bounds.tomorrowStart)),
      n(open().where('f.due_at', '>=', bounds.tomorrowStart)),
      n(base().whereIn('f.status', ['sent', 'completed'])),
      n(base().where('f.status', 'skipped')),
    ]);
    return { overdue, today, upcoming, completed, skipped, due: overdue + today };
  },

  /** Cancel open follow-ups (e.g. when a reply arrives). */
  /** Close every open follow-up of a thread. M8.3: `reason` 'reply' marks follow-ups a reply closed ("Closed by reply"). */
  closeOpen: (outreachId, status, db = getDb(), { reason } = {}) =>
    db('followups')
      .where({ outreach_id: outreachId })
      .whereIn('status', ['pending', 'drafted', 'approved'])
      .update({ status, completed_at: db.fn.now(), updated_at: db.fn.now(), ...(reason ? { skip_reason: reason } : {}) }),
};

export const addDays = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
};
