import { getDb } from '../db/connection.js';

export const oauthRepository = {
  getToken: (provider, db = getDb()) => db('oauth_tokens').where({ provider }).first(),
  upsertToken: (row, db = getDb()) => db('oauth_tokens').insert(row).onConflict('provider').merge(['account_email', 'refresh_token_enc', 'scopes', 'updated_at']),
  deleteToken: (provider, db = getDb()) => db('oauth_tokens').where({ provider }).del(),
  saveState: (row, db = getDb()) => db('oauth_states').insert(row),
  /** Atomically consume a state (single use). */
  async takeState(state, db = getDb()) {
    const row = await db('oauth_states').where({ state }).first();
    if (row) await db('oauth_states').where({ state }).del();
    await db('oauth_states').where('expires_at', '<', db.fn.now()).del();
    return row;
  },
};

export const emailRepository = {
  /** Emails reserved or sent today (local calendar day) — counts against the daily limit. */
  async countToday(db = getDb()) {
    const r = await db('email_messages').whereIn('status', ['sending', 'sent']).whereRaw("date(created_at, 'localtime') = date('now', 'localtime')").count({ n: '*' }).first();
    return Number(r.n);
  },
  async reserve(row, db = getDb()) {
    const [id] = await db('email_messages').insert({ ...row, status: 'sending' });
    return id;
  },
  findByKey: (key, db = getDb()) => db('email_messages').where({ idempotency_key: key }).first(),
  findById: (id, db = getDb()) => db('email_messages').where({ id }).first(),
  update: (id, data, db = getDb()) => db('email_messages').where({ id }).update({ ...data, updated_at: db.fn.now() }),
  forOutreach: (outreachId, db = getDb()) => db('email_messages').where({ outreach_id: outreachId }).orderBy('id'),
  lastSentForOutreach: (outreachId, db = getDb()) => db('email_messages').where({ outreach_id: outreachId, status: 'sent' }).orderBy('id', 'desc').first(),
};
