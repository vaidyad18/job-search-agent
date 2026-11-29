import { getDb } from '../db/connection.js';
import { PROFILE_SECTIONS } from '../schemas/profile.js';
import { parseJsonFields, serializeJsonFields } from './helpers.js';

const BASICS_JSON = ['links', 'preferred_roles', 'preferred_locations'];

export const profileRepository = {
  async getBasics(db = getDb()) {
    let row = await db('profile').orderBy('id').first();
    if (!row) {
      await db('profile').insert({});
      row = await db('profile').orderBy('id').first();
    }
    return parseJsonFields(row, BASICS_JSON);
  },

  async updateBasics(patch, db = getDb()) {
    const { id } = await this.getBasics(db);
    await db('profile').where({ id }).update({ ...serializeJsonFields(patch, BASICS_JSON), updated_at: db.fn.now() });
    return this.getBasics(db);
  },

  async listSection(section, db = getDb()) {
    const { table, json } = PROFILE_SECTIONS[section];
    const rows = await db(table).orderBy([{ column: 'sort_order' }, { column: 'id' }]);
    return rows.map((r) => parseJsonFields(r, json));
  },

  async getItem(section, id, db = getDb()) {
    const { table, json } = PROFILE_SECTIONS[section];
    return parseJsonFields(await db(table).where({ id }).first(), json);
  },

  async createItem(section, data, db = getDb()) {
    const { table, json } = PROFILE_SECTIONS[section];
    const max = await db(table).max({ m: 'sort_order' }).first();
    const [id] = await db(table).insert({ ...serializeJsonFields(data, json), sort_order: (max?.m ?? -1) + 1 });
    return this.getItem(section, id, db);
  },

  async updateItem(section, id, data, db = getDb()) {
    const { table, json } = PROFILE_SECTIONS[section];
    const n = await db(table).where({ id }).update({ ...serializeJsonFields(data, json), updated_at: db.fn.now() });
    return n ? this.getItem(section, id, db) : null;
  },

  async deleteItem(section, id, db = getDb()) {
    return db(PROFILE_SECTIONS[section].table).where({ id }).del();
  },

  async clearSection(section, db = getDb()) {
    return db(PROFILE_SECTIONS[section].table).del();
  },

  async reorder(section, ids, db = getDb()) {
    const { table } = PROFILE_SECTIONS[section];
    await db.transaction(async (trx) => {
      for (const [i, id] of ids.entries()) await trx(table).where({ id }).update({ sort_order: i });
    });
  },
};

export const resumeRepository = {
  list: (db = getDb()) =>
    db('resume_files').select('id', 'original_name', 'mime_type', 'size_bytes', 'is_active', 'created_at', db.raw('length(extracted_text) as text_length')).orderBy('id', 'desc'),
  get: (id, db = getDb()) => db('resume_files').where({ id }).first(),
  async create(data, db = getDb()) {
    return db.transaction(async (trx) => {
      await trx('resume_files').update({ is_active: false });
      const [id] = await trx('resume_files').insert({ ...data, is_active: true });
      return id;
    });
  },
  async setActive(id, db = getDb()) {
    await db.transaction(async (trx) => {
      await trx('resume_files').update({ is_active: false });
      await trx('resume_files').where({ id }).update({ is_active: true, updated_at: trx.fn.now() });
    });
  },
  delete: (id, db = getDb()) => db('resume_files').where({ id }).del(),
};
