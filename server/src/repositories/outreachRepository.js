import { getDb } from '../db/connection.js';
import { parseJsonFields } from './helpers.js';

function baseQuery(db) {
  return db('outreach as o')
    .join('jobs as j', 'j.id', 'o.job_id')
    .join('companies as c', 'c.id', 'j.company_id')
    .join('contacts as k', 'k.id', 'o.contact_id')
    .select(
      'o.*',
      'j.title as job_title',
      'c.id as company_id',
      'c.name as company_name',
      'k.full_name as contact_name',
      'k.designation as contact_designation',
      'k.email as contact_email',
      'k.linkedin_url as contact_linkedin_url',
      // M8.3: the Gmail thread of the first email sent (null if none, or if its ids are unknown)
      db.raw("(SELECT e.gmail_thread_id FROM email_messages e WHERE e.outreach_id = o.id AND e.status = 'sent' AND e.gmail_thread_id IS NOT NULL ORDER BY e.id LIMIT 1) AS gmail_thread_id")
    );
}

export const outreachRepository = {
  findById: (id, db = getDb()) => baseQuery(db).where('o.id', id).first(),
  findByKey: (job_id, contact_id, channel, db = getDb()) => db('outreach').where({ job_id, contact_id, channel }).first(),

  list({ status, channel, job_id, contact_id, company_id, search, from, to } = {}, db = getDb()) {
    const q = baseQuery(db).orderBy('o.updated_at', 'desc').orderBy('o.id', 'desc');
    if (status) q.where('o.status', status);
    if (channel) q.where('o.channel', channel);
    if (job_id) q.where('o.job_id', job_id);
    if (contact_id) q.where('o.contact_id', contact_id);
    if (company_id) q.where('c.id', company_id);
    if (from) q.where('o.created_at', '>=', from);
    if (to) q.where('o.created_at', '<', db.raw("date(?, '+1 day')", [to]));
    if (search) q.where((w) => w.whereILike('k.full_name', `%${search}%`).orWhereILike('j.title', `%${search}%`).orWhereILike('c.name', `%${search}%`).orWhereILike('o.subject', `%${search}%`));
    return q;
  },

  /** Other outreach to the same contact for different jobs (for the "already contacted" warning). */
  otherForContact: (contactId, excludeJobId, db = getDb()) =>
    db('outreach as o').join('jobs as j', 'j.id', 'o.job_id').select('o.id', 'o.status', 'o.channel', 'o.sent_at', 'j.title as job_title').where('o.contact_id', contactId).whereNot('o.job_id', excludeJobId),

  async create(data, db = getDb()) {
    const [id] = await db('outreach').insert(data);
    return id;
  },
  update: (id, data, db = getDb()) => db('outreach').where({ id }).update({ ...data, updated_at: db.fn.now() }),
  delete: (id, db = getDb()) => db('outreach').where({ id }).del(),

  async addVersion(row, db = getDb()) {
    const [id] = await db('outreach_versions').insert(row);
    return id;
  },
  versions: (outreachId, db = getDb()) => db('outreach_versions').where({ outreach_id: outreachId }).orderBy('id', 'desc'),
  findVersion: (id, db = getDb()) => db('outreach_versions').where({ id }).first(),

  addClaims: (rows, db = getDb()) => (rows.length ? db('message_claims').insert(rows) : Promise.resolve()),
  claims: (versionId, db = getDb()) => db('message_claims').where({ version_id: versionId }).orderBy([{ column: 'status', order: 'desc' }, { column: 'id' }]),
  findClaim: (id, db = getDb()) => db('message_claims').where({ id }).first(),
  dismissClaim: (id, db = getDb()) => db('message_claims').where({ id }).update({ status: 'dismissed', dismissed_at: db.fn.now() }),
  openClaimCount: async (versionId, db = getDb()) => Number((await db('message_claims').where({ version_id: versionId, status: 'unsupported' }).count({ n: '*' }).first()).n),

  addEvent: (outreach_id, event_type, payload = null, db = getDb()) => db('outreach_events').insert({ outreach_id, event_type, payload: payload ? JSON.stringify(payload) : null }),
  async events(outreachId, db = getDb()) {
    return (await db('outreach_events').where({ outreach_id: outreachId }).orderBy('id', 'desc')).map((e) => parseJsonFields(e, ['payload']));
  },
};
