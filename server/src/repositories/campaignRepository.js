import { getDb } from '../db/connection.js';
import { parseJsonFields } from './helpers.js';

export const campaignRepository = {
  async findByJob(jobId, db = getDb()) {
    return parseJsonFields(await db('campaigns').where({ job_id: jobId }).first(), ['settings']) ?? null;
  },
  async create(row, db = getDb()) {
    const [id] = await db('campaigns').insert({ ...row, settings: JSON.stringify(row.settings || {}) });
    return parseJsonFields(await db('campaigns').where({ id }).first(), ['settings']);
  },
  update: (id, data, db = getDb()) => db('campaigns').where({ id }).update({ ...data, ...(data.settings ? { settings: JSON.stringify(data.settings) } : {}), updated_at: db.fn.now() }),

  contacts: (campaignId, db = getDb()) =>
    db('campaign_contacts as cc')
      .join('contacts as k', 'k.id', 'cc.contact_id')
      .leftJoin('campaigns as c', 'c.id', 'cc.campaign_id')
      .leftJoin('job_contacts as jc', function () {
        this.on('jc.contact_id', 'cc.contact_id').andOn('jc.job_id', 'c.job_id');
      })
      .select('cc.*', 'k.full_name', 'k.designation', 'k.linkedin_url', 'k.email as email_address', 'k.email_status', 'k.review_status', 'k.role_level', 'k.email_search_note', 'jc.relevance_score', 'jc.relevance_reason')
      .where('cc.campaign_id', campaignId)
      .orderBy([{ column: 'jc.relevance_score', order: 'desc' }, { column: 'cc.id' }]),
  findContact: (id, db = getDb()) => db('campaign_contacts').where({ id }).first(),
  findContactBy: (campaignId, contactId, db = getDb()) => db('campaign_contacts').where({ campaign_id: campaignId, contact_id: contactId }).first(),
  async addContact(row, db = getDb()) {
    const [id] = await db('campaign_contacts').insert(row);
    return id;
  },
  updateContact: (id, data, db = getDb()) => db('campaign_contacts').where({ id }).update({ ...data, updated_at: db.fn.now() }),
  addEvent: (row, db = getDb()) => db('campaign_events').insert(row),
  events: (ccId, db = getDb()) => db('campaign_events').where({ campaign_contact_id: ccId }).orderBy('id', 'desc'),
};
