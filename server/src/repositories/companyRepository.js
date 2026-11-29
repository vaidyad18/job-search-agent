import { getDb } from '../db/connection.js';

export const companyRepository = {
  findById: (id, db = getDb()) => db('companies').where({ id }).first(),
  findByDomain: (domain, db = getDb()) => db('companies').where({ domain }).first(),
  findByNormalizedName: (n, db = getDb()) => db('companies').where({ normalized_name: n }).first(),

  async create(data, db = getDb()) {
    const [id] = await db('companies').insert(data);
    return this.findById(id, db);
  },

  async update(id, data, db = getDb()) {
    await db('companies').where({ id }).update({ ...data, updated_at: db.fn.now() });
    return this.findById(id, db);
  },

  list({ search } = {}, db = getDb()) {
    const q = db('companies as c')
      .select('c.*')
      .select(db.raw('(select count(*) from jobs j where j.company_id = c.id) as job_count'))
      .select(db.raw("(select count(*) from contacts k where k.company_id = c.id and k.review_status != 'rejected') as contact_count"))
      .orderBy('c.name');
    if (search) q.whereILike('c.name', `%${search}%`);
    return q;
  },
};
