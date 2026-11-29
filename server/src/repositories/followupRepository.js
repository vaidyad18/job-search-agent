import { getDb } from '../db/connection.js';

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
  async create(row, db = getDb()) {
    const [id] = await db('followups').insert(row);
    return id;
  },
  update: (id, data, db = getDb()) => db('followups').where({ id }).update({ ...data, updated_at: db.fn.now() }),
  /** Cancel open follow-ups (e.g. when a reply arrives). */
  closeOpen: (outreachId, status, db = getDb()) =>
    db('followups').where({ outreach_id: outreachId }).whereIn('status', ['pending', 'drafted', 'approved']).update({ status, completed_at: db.fn.now(), updated_at: db.fn.now() }),
};

export const addDays = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
};
