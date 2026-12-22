import crypto from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { domainFromUrl, normalizeEmail, normalizeLinkedInProfile, normalizePersonName } from '../../utils/normalize.js';
import { TRUST_RANK, EMAIL_STATUS_TO_TRUST, maxEmailStatus, maxTrust, normalizeObserved } from './trust.js';
import { classifyLevel, ROLE_LEVELS } from './roles.js';

/**
 * M7.1 evidence model: every displayed contact field resolves to observations, each with its own source, origin,
 * trust and dates. The contacts table keeps the resolved values as a cache so campaigns, outreach and Gmail keep
 * working unchanged; only resolve() below writes those cached columns for discovered values.
 *
 * Resolution rules for one field:
 *   1. Values you rejected are never shown (an automated source repeating a rejected value doesn't bring it back).
 *   2. Your latest own value (user observation) wins over everything automated — discovery never overwrites it.
 *   3. A backfilled (pre-M7) value stays as it was shown before M7; newer disagreeing evidence is shown as a conflict.
 *   4. Otherwise: higher trust, then more INDEPENDENT sources, then the most recently observed.
 *      Independence = distinct (source type, website host). Repeats from the same source, or several pages of the
 *      same site, count once.
 * Identity keys (email, LinkedIn, GitHub) are stricter, as before M7: automation only fills an empty key or raises
 * the status of the same address; a different address is kept as a conflicting observation, never switched to.
 */

export const PRECEDENCE_FIELDS = ['full_name', 'designation', 'department', 'location'];
export const KEY_FIELDS = ['email', 'linkedin_url', 'github_username'];
const CACHED_FIELDS = [...PRECEDENCE_FIELDS, ...KEY_FIELDS];
const USER_SOURCE_EVIDENCE = 'Entered or confirmed by you';

const independenceKey = (o) => (o.origin === 'user' ? 'user' : o.source_type ? `${o.source_type}|${domainFromUrl(o.source_url) || 'no-url'}` : `legacy|${o.id}`);
const byNewest = (a, b) => String(b.last_observed_at).localeCompare(String(a.last_observed_at)) || b.id - a.id;

/** Group active observations of one field by normalized value, with the facts resolution needs. */
function candidatesOf(obs) {
  const groups = new Map();
  for (const o of obs) {
    if (!groups.has(o.normalized_value)) groups.set(o.normalized_value, { normalized_value: o.normalized_value, observations: [] });
    groups.get(o.normalized_value).observations.push(o);
  }
  return [...groups.values()].map((g) => {
    const automated = g.observations.filter((o) => o.origin !== 'user');
    const newest = [...g.observations].sort(byNewest)[0];
    return {
      ...g,
      value: newest.value,
      trust: g.observations.reduce((t, o) => maxTrust(t, o.trust), 'inferred'),
      independent_sources: new Set(automated.map(independenceKey)).size,
      last_observed_at: newest.last_observed_at,
      backfilled: g.observations.some((o) => o.backfilled),
      user: g.observations.filter((o) => o.origin === 'user').sort(byNewest)[0] || null,
    };
  });
}

const rankCandidates = (cands) =>
  [...cands].sort(
    (a, b) =>
      TRUST_RANK[b.trust] - TRUST_RANK[a.trust] ||
      b.independent_sources - a.independent_sources ||
      String(b.last_observed_at).localeCompare(String(a.last_observed_at)) ||
      Math.max(...b.observations.map((o) => o.id)) - Math.max(...a.observations.map((o) => o.id))
  );

/**
 * Choose the displayed value of one field. Returns { chosen, conflict, candidates } (chosen = null → empty field).
 * `current` is the cached value (only used for identity keys), `taken(value)` says another contact holds that key.
 */
export function chooseValue(field, obs, { current = null, taken = () => false } = {}) {
  const rejected = new Set(obs.filter((o) => o.state === 'user_rejected').map((o) => o.normalized_value));
  const active = obs.filter((o) => o.state === 'active');
  const cands = candidatesOf(active);
  // Your newest own value wins outright.
  const userObs = active.filter((o) => o.origin === 'user').sort(byNewest)[0];
  const visible = cands.filter((c) => c.user || !rejected.has(c.normalized_value));
  let chosen = null;
  if (userObs) chosen = visible.find((c) => c.normalized_value === userObs.normalized_value) || null;
  else if (KEY_FIELDS.includes(field)) {
    // Keep the address already shown; only an empty (or rejected) key is filled, never with one another contact holds.
    const cur = current ? normalizeObserved(field, current) : null;
    chosen = (cur && visible.find((c) => c.normalized_value === cur)) || rankCandidates(visible.filter((c) => !taken(c)))[0] || null;
  } else {
    chosen = visible.find((c) => c.backfilled) || rankCandidates(visible)[0] || null;
  }
  const others = visible.filter((c) => c !== chosen);
  // A conflict: another value at least as trusted as the shown one (unless the shown one is your own).
  const conflict = !!chosen && !chosen.user && others.some((c) => TRUST_RANK[c.trust] >= TRUST_RANK[chosen.trust]);
  return { chosen, conflict, candidates: visible, rejected: [...rejected] };
}

/** Email status of the chosen address: your own status if you set one, else the best status any source supports. */
function emailStatusOf(chosen) {
  if (!chosen) return 'none';
  if (chosen.user) return chosen.user.email_status || 'user_confirmed';
  return chosen.observations.reduce((s, o) => maxEmailStatus(s, o.email_status || 'none'), 'none');
}

async function loadObservations(contactId, db) {
  return db('contact_observations as o')
    .leftJoin('contact_sources as s', 's.id', 'o.source_id')
    .where('o.contact_id', contactId)
    .select('o.*', 's.source_type', 's.source_url', 's.evidence_snippet', 's.retrieved_at')
    .orderBy('o.id');
}

export const evidence = {
  /**
   * Record one observed value. The same value from the same source only refreshes its dates and repeat count
   * (never an extra independent source); its trust/status can rise but never fall.
   */
  async record({ contact_id, field, value, source_id, origin, trust, email_status = null }, db = getDb()) {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const normalized_value = normalizeObserved(field, value);
    if (!normalized_value) return null;
    const q = db('contact_observations').where({ contact_id, field, normalized_value });
    const existing = await (source_id ? q.where({ source_id }) : q.whereNull('source_id').where({ origin })).first();
    const now = db.fn.now();
    if (existing) {
      const patch = { last_observed_at: now, times_observed: existing.times_observed + 1, updated_at: now, trust: maxTrust(existing.trust, trust) };
      if (field === 'email') patch.email_status = maxEmailStatus(existing.email_status || 'none', email_status || 'none');
      if (origin === 'user' && existing.state !== 'active') patch.state = 'active'; // you re-entered a value you had replaced or cleared
      await db('contact_observations').where({ id: existing.id }).update(patch);
      return existing.id;
    }
    const [id] = await db('contact_observations').insert({ contact_id, field, value: String(value).trim(), normalized_value, source_id: source_id ?? null, origin, trust, email_status: field === 'email' ? email_status : null, state: 'active' });
    return id;
  },

  /** The contact's "you" source row, created on first use. */
  async userSourceId(contactId, db = getDb()) {
    const row = await db('contact_sources').where({ contact_id: contactId, source_type: 'manual' }).orderBy('id').first();
    if (row) return row.id;
    const [id] = await db('contact_sources').insert({ contact_id: contactId, source_type: 'manual', origin: 'user', source_url: null, evidence_snippet: USER_SOURCE_EVIDENCE, fields_supported: '[]' });
    return id;
  },

  /** You set a field: your new value replaces your earlier ones (superseded, kept as history). null clears the field. */
  async recordUser(contactId, field, value, { email_status } = {}, db = getDb()) {
    if (value === null || value === undefined || String(value).trim() === '') return this.rejectField(contactId, field, db);
    const normalized = normalizeObserved(field, value);
    await db('contact_observations').where({ contact_id: contactId, field, origin: 'user', state: 'active' }).whereNot({ normalized_value: normalized }).update({ state: 'superseded', updated_at: db.fn.now() });
    const source_id = await this.userSourceId(contactId, db);
    // You may also say what you know about an email you typed (e.g. "public, not verified"): that status is kept as is.
    const status = field === 'email' ? email_status || 'user_confirmed' : null;
    const trust = field === 'email' ? EMAIL_STATUS_TO_TRUST[status] : 'user_confirmed';
    const id = await this.record({ contact_id: contactId, field, value, source_id, origin: 'user', trust, email_status: status }, db);
    // Your own latest statement replaces your earlier one on the same value (it may go down as well as up).
    await db('contact_observations').where({ id }).update({ trust, email_status: status });
    return id;
  },

  /** You cleared a field: every value currently on record for it is rejected and won't be shown again from automation. */
  async rejectField(contactId, field, db = getDb()) {
    await db('contact_observations').where({ contact_id: contactId, field }).whereIn('state', ['active', 'superseded']).update({ state: 'user_rejected', updated_at: db.fn.now() });
    return null;
  },

  /**
   * Recompute the cached contact columns from the evidence. Writes only columns whose value changed, so resolving a
   * contact without new evidence is a no-op (tested on backfilled data).
   */
  async resolve(contactId, db = getDb()) {
    const contact = await db('contacts').where({ id: contactId }).first();
    if (!contact) return null;
    const obs = await loadObservations(contactId, db);
    const patch = {};
    for (const field of CACHED_FIELDS) {
      const fieldObs = obs.filter((o) => o.field === field);
      if (!fieldObs.length) continue; // nothing on record for this field: leave the cached value alone
      const others = KEY_FIELDS.includes(field) ? await db('contacts').where({ company_id: contact.company_id }).whereNot({ id: contactId }).whereNotNull(field === 'linkedin_url' ? 'linkedin_url_normalized' : field).pluck(field === 'linkedin_url' ? 'linkedin_url_normalized' : field) : [];
      const takenSet = new Set(others.map((v) => String(v).toLowerCase()));
      const { chosen } = chooseValue(field, fieldObs, { current: contact[field], taken: (c) => takenSet.has(c.normalized_value) });
      const value = chosen ? chosen.value : null;
      if (field === 'email') {
        const email = value ? normalizeEmail(value) : null;
        const status = email ? emailStatusOf(chosen) : 'none';
        if (email !== contact.email) patch.email = email;
        if (status !== contact.email_status) patch.email_status = status;
        if (email !== contact.email) {
          patch.email_source_url = chosen ? [...chosen.observations].sort(byNewest).find((o) => o.source_url)?.source_url ?? null : null;
          // A deliverability result belongs to the address that was checked (M7.3).
          Object.assign(patch, { email_deliverability: 'unknown', email_deliverability_checked_at: null, email_deliverability_provider: null });
        }
        continue;
      }
      if (field === 'linkedin_url') {
        if (normalizeObserved(field, value || '') !== normalizeObserved(field, contact.linkedin_url || '')) Object.assign(patch, { linkedin_url: value, linkedin_url_normalized: value ? normalizeLinkedInProfile(value) : null });
        continue;
      }
      if (field === 'github_username') {
        const v = value ? value.toLowerCase() : null;
        if (v !== contact.github_username) patch.github_username = v;
        continue;
      }
      if (field === 'full_name' && !value) continue; // a contact always keeps a name
      if ((value ?? null) !== (contact[field] ?? null)) patch[field] = value;
    }
    if ('full_name' in patch) patch.normalized_name = normalizePersonName(patch.full_name);
    if ('designation' in patch) {
      const oldLevel = contact.role_level || classifyLevel(contact.designation);
      const role_level = classifyLevel(patch.designation);
      patch.role_level = role_level;
      // Recompute the category only if you hadn't changed it from the one the old title implied.
      if (contact.role_category === ROLE_LEVELS[oldLevel]?.category) patch.role_category = ROLE_LEVELS[role_level].category;
    }
    if (Object.keys(patch).length) await db('contacts').where({ id: contactId }).update({ ...patch, updated_at: db.fn.now() });
    return patch;
  },

  /** Per-field provenance for display: the shown value, its trust, sources with evidence, dates, conflicts, history. */
  async view(contactId, db = getDb()) {
    const contact = await db('contacts').where({ id: contactId }).first();
    if (!contact) return null;
    const obs = await loadObservations(contactId, db);
    const out = {};
    for (const field of [...CACHED_FIELDS, 'company']) {
      const fieldObs = obs.filter((o) => o.field === field);
      if (!fieldObs.length) continue;
      const { chosen, conflict, candidates } = chooseValue(field, fieldObs, { current: field === 'company' ? null : contact[field] });
      const describe = (c) => ({
        value: c.value,
        trust: c.user ? c.user.trust : c.trust,
        independent_sources: c.independent_sources,
        last_observed_at: c.last_observed_at,
        historical: c.backfilled,
        sources: c.observations.map((o) => ({
          origin: o.origin,
          trust: o.trust,
          source_type: o.source_type || null,
          source_url: o.source_url || null,
          evidence: o.evidence_snippet || null,
          first_observed_at: o.first_observed_at,
          last_observed_at: o.last_observed_at,
          times_observed: o.times_observed,
          historical: !!o.backfilled,
          ...(field === 'email' ? { email_status: o.email_status } : {}),
        })),
      });
      out[field] = {
        value: chosen ? chosen.value : null,
        trust: chosen ? (chosen.user ? chosen.user.trust : chosen.trust) : null,
        user_confirmed: !!chosen?.user && chosen.user.trust === 'user_confirmed',
        historical: !!chosen?.backfilled && !chosen.user,
        conflict,
        shown: chosen ? describe(chosen) : null,
        alternatives: candidates.filter((c) => c !== chosen).map(describe),
      };
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Suppression of deleted people ("Delete and forget"). Only keyed hashes are stored, never readable values.

const SUPPRESSION_KEY_SETTING = 'contact_suppression_key';

/** Local HMAC key, generated once and kept in user_settings (never returned by the settings API). */
async function suppressionKey(db) {
  const row = await db('user_settings').where({ key: SUPPRESSION_KEY_SETTING }).first('value');
  if (row) return JSON.parse(row.value);
  const key = crypto.randomBytes(32).toString('hex');
  await db('user_settings').insert({ key: SUPPRESSION_KEY_SETTING, value: JSON.stringify(key) }).onConflict('key').ignore();
  return JSON.parse((await db('user_settings').where({ key: SUPPRESSION_KEY_SETTING }).first('value')).value);
}

/** Identity keys of a person: { type, value } with normalized values. */
export function identityKeys({ full_name, email, linkedin_url, github_username }) {
  const keys = [];
  const li = linkedin_url ? normalizeLinkedInProfile(linkedin_url) : null;
  if (li) keys.push({ type: 'linkedin', value: li });
  if (email) keys.push({ type: 'email', value: normalizeEmail(email) });
  if (github_username) keys.push({ type: 'github', value: String(github_username).toLowerCase() });
  const name = normalizePersonName(full_name);
  if (name) keys.push({ type: 'name', value: name });
  return keys;
}

const hashKey = (secret, companyId, { type, value }) => crypto.createHmac('sha256', secret).update(`${companyId}|${type}|${value}`).digest('hex');

export const suppressions = {
  /** Store hashes for every identity key ever recorded for this person (cached values and all observations). */
  async add(companyId, keyList, db = getDb()) {
    if (!keyList.length) return 0;
    const secret = await suppressionKey(db);
    const rows = [...new Map(keyList.map((k) => [`${k.type}|${k.value}`, k])).values()].map((k) => ({ company_id: companyId, key_type: k.type, key_hash: hashKey(secret, companyId, k) }));
    await db('contact_suppressions').insert(rows).onConflict(['company_id', 'key_type', 'key_hash']).ignore();
    return rows.length;
  },

  async isSuppressed(companyId, person, db = getDb()) {
    const keys = identityKeys(person);
    if (!keys.length || !(await db('contact_suppressions').where({ company_id: companyId }).first('id'))) return false;
    const secret = await suppressionKey(db);
    const hashes = keys.map((k) => hashKey(secret, companyId, k));
    return !!(await db('contact_suppressions').where({ company_id: companyId }).whereIn('key_hash', hashes).first('id'));
  },

  /**
   * You added this person yourself: lift any suppression that matches them. Only contactService.createManual (your
   * explicit action) may call this, and it audit-logs the lift. Discovery and merging never lift a suppression.
   */
  async lift(companyId, person, db = getDb()) {
    const keys = identityKeys(person);
    if (!keys.length) return 0;
    const secret = await suppressionKey(db);
    return db('contact_suppressions').where({ company_id: companyId }).whereIn('key_hash', keys.map((k) => hashKey(secret, companyId, k))).del();
  },
};
