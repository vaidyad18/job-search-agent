import { getDb } from '../db/connection.js';
import { parseJsonFields, serializeJsonFields } from './helpers.js';

const JSON_FIELDS = ['required_skills', 'nice_to_have_skills', 'raw_extraction', 'responsibilities', 'qualifications', 'education_requirements', 'tech_stack', 'key_requirements', 'benefits', 'hiring_contacts', 'field_meta'];
const parse = (r) => parseJsonFields(r, JSON_FIELDS);

/** A LIKE pattern matching `s` literally anywhere (%, _ and \\ in user input are escaped). Case-insensitive for ASCII in SQLite. */
const contains = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const LIKE = "LIKE ? ESCAPE '\\'";
const PREVIEW_CHARS = 320;
/** SQLite stores created_at as 'YYYY-MM-DD HH:MM:SS' (UTC). */
const sqlTime = (d) => d.toISOString().slice(0, 19).replace('T', ' ');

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

  async list({ search, status, company_id, tracked } = {}, db = getDb()) {
    const q = baseQuery(db).orderBy('j.created_at', 'desc').orderBy('j.id', 'desc');
    if (search) q.where((w) => w.whereILike('j.title', `%${search}%`).orWhereILike('c.name', `%${search}%`));
    if (status) q.where('a.status', status);
    if (company_id) q.where('j.company_id', company_id);
    if (tracked) q.whereNotNull('a.id');
    return (await q).map((r) => {
      const { description, original_description, raw_extraction, field_meta, ...rest } = parse(r);
      return rest;
    });
  },

  /**
   * Job Feed page. `statuses`: feed states to include. `search`: every whitespace-separated term must appear in the
   * title, company name or description. `location`: substring. `since`: Date, discovered (created) at or after.
   * Returns { items, total }; items carry a description preview, not the full description.
   */
  async feedPage({ statuses, search, location, workplace_type, employment_type, since, sort = 'newest', limit = 20, offset = 0 } = {}, db = getDb()) {
    const q = db('jobs as j').join('companies as c', 'c.id', 'j.company_id').leftJoin('applications as a', 'a.job_id', 'j.id');
    if (statuses?.length) q.whereIn('j.feed_status', statuses);
    for (const term of (search || '').split(/\s+/).filter(Boolean).slice(0, 10)) {
      q.where((w) => w.whereRaw(`j.title ${LIKE}`, [contains(term)]).orWhereRaw(`c.name ${LIKE}`, [contains(term)]).orWhereRaw(`j.description ${LIKE}`, [contains(term)]));
    }
    if (location) q.whereRaw(`j.location ${LIKE}`, [contains(location)]);
    if (workplace_type) q.where('j.workplace_type', workplace_type);
    if (employment_type) q.where('j.employment_type', employment_type);
    if (since) q.where('j.created_at', '>=', sqlTime(since));

    const total = Number((await q.clone().count({ n: '*' }).first()).n);
    const dir = sort === 'oldest' ? 'asc' : 'desc';
    const rows = await q
      .select(
        'j.id', 'j.title', 'j.location', 'j.workplace_type', 'j.employment_type', 'j.experience_text', 'j.experience_min', 'j.experience_max',
        'j.job_url', 'j.application_url', 'j.source_type', 'j.feed_status', 'j.created_at', 'j.updated_at',
        db.raw(`substr(j.description, 1, ${PREVIEW_CHARS * 3}) as description_head`),
        db.raw('length(j.description) as description_length'),
        'c.name as company_name', 'a.id as application_id', 'a.status as application_status'
      )
      .orderBy('j.created_at', dir)
      .orderBy('j.id', dir)
      .limit(limit)
      .offset(offset);
    const items = rows.map(({ description_head, description_length, ...r }) => {
      const text = (description_head || '').replace(/\s+/g, ' ').trim();
      const cut = text.length > PREVIEW_CHARS || description_length > PREVIEW_CHARS * 3;
      return { ...r, description_preview: text ? (cut ? `${text.slice(0, PREVIEW_CHARS).trimEnd()}…` : text) : null, tracked: r.application_id != null };
    });
    return { items, total };
  },

  async feedCounts(db = getDb()) {
    const rows = await db('jobs').select('feed_status').count({ n: '*' }).groupBy('feed_status');
    return Object.fromEntries(rows.map((r) => [r.feed_status, Number(r.n)]));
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
