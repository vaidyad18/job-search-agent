import { getDb } from '../db/connection.js';
import { parseJsonFields, serializeJsonFields } from './helpers.js';

const JSON_FIELDS = ['required_skills', 'nice_to_have_skills', 'raw_extraction', 'responsibilities', 'qualifications', 'education_requirements', 'tech_stack', 'key_requirements', 'benefits', 'hiring_contacts', 'field_meta'];
const parse = (r) => parseJsonFields(r, JSON_FIELDS);

function baseQuery(db) {
  return db('jobs as j')
    .join('companies as c', 'c.id', 'j.company_id')
    .leftJoin('applications as a', 'a.job_id', 'j.id')
    .select('j.*', 'c.name as company_name', 'c.domain as company_domain', 'a.id as application_id', 'a.status as application_status', 'a.applied_at');
}

export const jobRepository = {
  async findById(id, db = getDb()) {
    return parse(await baseQuery(db).where('j.id', id).first());
  },

  findByNormalizedUrl: (u, db = getDb()) => db('jobs').where({ job_url_normalized: u }).first(),
  findByAts: (source_type, ats_job_id, db = getDb()) => db('jobs').where({ source_type, ats_job_id }).first(),

  async list({ search, status, company_id } = {}, db = getDb()) {
    const q = baseQuery(db).orderBy('j.created_at', 'desc').orderBy('j.id', 'desc');
    if (search) q.where((w) => w.whereILike('j.title', `%${search}%`).orWhereILike('c.name', `%${search}%`));
    if (status) q.where('a.status', status);
    if (company_id) q.where('j.company_id', company_id);
    return (await q).map((r) => {
      const { description, original_description, raw_extraction, field_meta, ...rest } = parse(r);
      return rest;
    });
  },

  async create(data, db = getDb()) {
    const [id] = await db('jobs').insert(serializeJsonFields(data, JSON_FIELDS));
    return id;
  },

  async update(id, data, db = getDb()) {
    return db('jobs').where({ id }).update({ ...serializeJsonFields(data, JSON_FIELDS), updated_at: db.fn.now() });
  },

  delete: (id, db = getDb()) => db('jobs').where({ id }).del(),
};
