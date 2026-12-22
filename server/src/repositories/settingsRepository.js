import { getDb } from '../db/connection.js';

export const settingsRepository = {
  async getAll(db = getDb()) {
    const rows = await db('user_settings').select('key', 'value');
    return Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
  },

  async get(key, db = getDb()) {
    const row = await db('user_settings').where({ key }).first('value');
    if (!row) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  },

  async setMany(entries, db = getDb()) {
    const rows = Object.entries(entries).map(([key, value]) => ({ key, value: JSON.stringify(value), updated_at: db.fn.now() }));
    if (!rows.length) return;
    await db('user_settings').insert(rows).onConflict('key').merge(['value', 'updated_at']);
  },
};
