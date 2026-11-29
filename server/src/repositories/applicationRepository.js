import { getDb } from '../db/connection.js';

function baseQuery(db) {
  return db('applications as a')
    .join('jobs as j', 'j.id', 'a.job_id')
    .join('companies as c', 'c.id', 'j.company_id')
    .select(
      'a.*',
      'j.title as job_title',
      'j.job_url',
      'j.application_url',
      'j.location',
      'c.id as company_id',
      'c.name as company_name',
      db.raw("(select min(i.scheduled_at) from interviews i where i.application_id = a.id and i.scheduled_at >= datetime('now')) as next_interview_at")
    );
}

export const applicationRepository = {
  findById: (id, db = getDb()) => baseQuery(db).where('a.id', id).first(),
  findByJobId: (jobId, db = getDb()) => db('applications').where({ job_id: jobId }).first(),

  list({ status, search } = {}, db = getDb()) {
    const q = baseQuery(db).orderBy('a.updated_at', 'desc').orderBy('a.id', 'desc');
    if (status) q.where('a.status', status);
    if (search) q.where((w) => w.whereILike('j.title', `%${search}%`).orWhereILike('c.name', `%${search}%`));
    return q;
  },

  async create(jobId, db = getDb()) {
    const [id] = await db('applications').insert({ job_id: jobId, status: 'saved' });
    await db('application_status_history').insert({ application_id: id, from_status: null, to_status: 'saved' });
    return id;
  },

  update: (id, data, db = getDb()) => db('applications').where({ id }).update({ ...data, updated_at: db.fn.now() }),
  addHistory: (row, db = getDb()) => db('application_status_history').insert(row),
  history: (id, db = getDb()) => db('application_status_history').where({ application_id: id }).orderBy('id', 'desc'),

  interviews: (id, db = getDb()) => db('interviews').where({ application_id: id }).orderBy('scheduled_at'),
  findInterview: (id, db = getDb()) => db('interviews').where({ id }).first(),
  async createInterview(data, db = getDb()) {
    const [id] = await db('interviews').insert(data);
    return this.findInterview(id, db);
  },
  async updateInterview(id, data, db = getDb()) {
    await db('interviews').where({ id }).update({ ...data, updated_at: db.fn.now() });
    return this.findInterview(id, db);
  },
  deleteInterview: (id, db = getDb()) => db('interviews').where({ id }).del(),
};
