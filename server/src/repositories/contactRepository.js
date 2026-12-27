import { getDb } from '../db/connection.js';
import { parseJsonFields } from './helpers.js';

export const contactRepository = {
  findById: (id, db = getDb()) =>
    db('contacts as k').join('companies as c', 'c.id', 'k.company_id').select('k.*', 'c.name as company_name').where('k.id', id).first(),

  list({ company_id, review_status, search } = {}, db = getDb()) {
    const q = db('contacts as k')
      .join('companies as c', 'c.id', 'k.company_id')
      .select('k.*', 'c.name as company_name')
      .select(db.raw('(select count(*) from job_contacts jc where jc.contact_id = k.id) as job_count'))
      .orderBy('k.updated_at', 'desc')
      .orderBy('k.id', 'desc');
    if (company_id) q.where('k.company_id', company_id);
    if (review_status) q.where('k.review_status', review_status);
    if (search) q.where((w) => w.whereILike('k.full_name', `%${search}%`).orWhereILike('k.designation', `%${search}%`).orWhereILike('c.name', `%${search}%`));
    return q;
  },

  /** Strong identity match within a company: LinkedIn profile, email, or GitHub username. */
  findStrongMatch(companyId, { linkedin_url_normalized, email, github_username }, db = getDb()) {
    const conds = [];
    if (linkedin_url_normalized) conds.push(['linkedin_url_normalized', linkedin_url_normalized]);
    if (email) conds.push(['email', email]);
    if (github_username) conds.push(['github_username', github_username]);
    if (!conds.length) return null;
    return db('contacts')
      .where('company_id', companyId)
      .where((w) => conds.forEach(([c, v], i) => (i ? w.orWhere(c, v) : w.where(c, v))))
      .first();
  },

  findByName: (companyId, normalized_name, db = getDb()) => db('contacts').where({ company_id: companyId, normalized_name }),

  async create(data, db = getDb()) {
    const [id] = await db('contacts').insert(data);
    return id;
  },

  update: (id, data, db = getDb()) => db('contacts').where({ id }).update({ ...data, updated_at: db.fn.now() }),
  delete: (id, db = getDb()) => db('contacts').where({ id }).del(),

  async addSource(row, db = getDb()) {
    const [id] = await db('contact_sources').insert({ ...row, fields_supported: JSON.stringify(row.fields_supported || []) });
    return id;
  },
  /** The existing source row with this type and URL (the same source is never stored twice for a contact). */
  findSource: (contactId, source_type, source_url, db = getDb()) =>
    db('contact_sources').where({ contact_id: contactId, source_type }).andWhere((w) => (source_url ? w.where({ source_url }) : w.whereNull('source_url'))).orderBy('id').first(),
  /** The source row with this type, URL and exact evidence text. */
  findSourceWithEvidence: (contactId, { source_type, source_url, evidence_snippet }, db = getDb()) => db('contact_sources').where({ contact_id: contactId, source_type, source_url, evidence_snippet }).orderBy('id').first(),
  async sources(contactId, db = getDb()) {
    return (await db('contact_sources').where({ contact_id: contactId }).orderBy('id')).map((r) => parseJsonFields(r, ['fields_supported']));
  },
  async hasSource(contactId, source_type, source_url, db = getDb()) {
    return !!(await db('contact_sources').where({ contact_id: contactId, source_type }).andWhere((w) => (source_url ? w.where({ source_url }) : w.whereNull('source_url'))).first());
  },

  /** Insert or re-score a link: every column given is refreshed except the identity of the link and how it was made. */
  linkToJob: (row, db = getDb()) =>
    db('job_contacts')
      .insert(row)
      .onConflict(['job_id', 'contact_id'])
      .merge(Object.keys(row).filter((k) => !['job_id', 'contact_id', 'link_source', 'created_at'].includes(k))),
  unlinkFromJob: (job_id, contact_id, db = getDb()) => db('job_contacts').where({ job_id, contact_id }).del(),
  jobLinks: (contactId, db = getDb()) =>
    db('job_contacts as jc')
      .join('jobs as j', 'j.id', 'jc.job_id')
      .select('jc.*', 'j.title as job_title', 'j.department as job_department', 'j.required_skills')
      .where('jc.contact_id', contactId),

  forJob: (jobId, db = getDb()) =>
    db('job_contacts as jc')
      .join('contacts as k', 'k.id', 'jc.contact_id')
      .select('k.*', 'jc.relevance_score', 'jc.confidence_score', 'jc.relevance_reason', 'jc.relevance_components', 'jc.relevance_computed_at', 'jc.ai_relevance', 'jc.selection', 'jc.selection_updated_at', 'jc.link_source')
      .where('jc.job_id', jobId)
      .orderBy([{ column: 'jc.relevance_score', order: 'desc' }, { column: 'k.id' }]),
};
