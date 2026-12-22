/**
 * M7.1 — Evidence model and trust correction. Additive only: no existing column is changed or dropped,
 * and no existing value in contacts / contact_sources / job_contacts is rewritten.
 *
 *  - contact_sources.origin: where a source's information comes from (see CONTACT_ORIGINS in db/enums.js).
 *  - contact_observations: one row per value of one field seen in one source, with its own trust and dates.
 *    The contacts columns stay as a cache of the resolved values (services/contacts/evidence.js writes them).
 *  - contact_suppressions: keyed hashes of people you deleted with "Delete and forget", so discovery skips them.
 *    No readable personal data is stored there.
 *  - contacts: identity / employment / deliverability columns, filled from M7.5 onwards (all empty for now).
 *  - job_contacts.relevance_components: per-component relevance, filled from M7.5 onwards.
 *
 * Backfill: each existing contact gets one observation per non-empty field, marked backfilled=true ("historical
 * evidence"). Its trust is capped at "public" (we can't be sure which source supplied a value that a pre-M7 merge kept),
 * except values from a manual source (user_confirmed) and the email, whose stored email_status is copied exactly
 * so that no email becomes sendable or unsendable. The backfill logic is self-contained on purpose: a migration
 * must not depend on application code that may change later.
 *
 * New columns are plain strings validated in code (no CHECK constraints), as in migration 007, so the contacts
 * table never has to be rebuilt.
 */

const BACKFILL_FIELDS = ['full_name', 'designation', 'department', 'location', 'email', 'linkedin_url', 'github_username'];
const EMAIL_STATUS_TO_TRUST = { verified_public: 'verified', user_confirmed: 'user_confirmed', public_unverified: 'public', inferred: 'inferred', none: 'inferred' };

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
const sameOrg = (host, domain) => !!host && !!domain && (host === domain || host.endsWith(`.${domain}`));
const parseList = (v) => {
  try {
    const x = typeof v === 'string' ? JSON.parse(v) : v;
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
};
const norm = (field, v) => {
  const s = String(v ?? '').trim();
  if (field === 'email' || field === 'github_username' || field === 'linkedin_url') return s.toLowerCase();
  return s.toLowerCase().replace(/\s+/g, ' ');
};
const isInbox = (c) => /hiring inbox$/i.test(c.full_name || '') || /team inbox \(not an individual\)/i.test(c.designation || '');

/** Pre-M7 rule for a source's origin. Same rules as services/contacts/trust.js#deriveOrigin, frozen here. */
export function legacyOrigin(src, companyDomain) {
  const host = hostOf(src.source_url);
  switch (src.source_type) {
    case 'manual':
      return 'user';
    case 'job_posting':
      return 'company_controlled';
    case 'team_page':
    case 'company_website':
    case 'blog':
      return sameOrg(host, companyDomain) ? 'company_controlled' : 'third_party';
    case 'github':
      return 'self_published';
    case 'search_api':
      if (/email finder/i.test(src.evidence_snippet || '')) return 'data_provider';
      if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return 'search_snippet';
      return 'third_party';
    default:
      return 'legacy';
  }
}

export async function up(knex) {
  await knex.schema.alterTable('contact_sources', (t) => {
    t.string('origin'); // CONTACT_ORIGINS
  });

  await knex.schema.createTable('contact_observations', (t) => {
    t.increments('id');
    t.integer('contact_id').notNullable().references('id').inTable('contacts').onDelete('CASCADE');
    t.string('field').notNullable(); // OBSERVED_FIELDS
    t.text('value').notNullable();
    t.string('normalized_value').notNullable();
    // The source that showed this value. NULL only for backfilled values whose source is unknown.
    t.integer('source_id').references('id').inTable('contact_sources').onDelete('CASCADE');
    t.string('origin').notNullable(); // CONTACT_ORIGINS
    t.string('trust').notNullable(); // FIELD_TRUST
    t.string('email_status'); // email observations only: the exact email status this observation supports
    t.string('state').notNullable().defaultTo('active'); // OBSERVATION_STATES
    t.boolean('backfilled').notNullable().defaultTo(false); // recorded before M7 ("historical evidence")
    t.timestamp('first_observed_at').notNullable().defaultTo(knex.fn.now());
    t.timestamp('last_observed_at').notNullable().defaultTo(knex.fn.now());
    t.integer('times_observed').notNullable().defaultTo(1); // repeats from the same source; never counted as independent
    t.timestamps(true, true);
    t.unique(['contact_id', 'field', 'normalized_value', 'source_id']);
    t.index(['contact_id', 'field', 'state']);
  });

  await knex.schema.createTable('contact_suppressions', (t) => {
    t.increments('id');
    t.integer('company_id').notNullable().references('id').inTable('companies').onDelete('CASCADE');
    t.string('key_type').notNullable(); // linkedin | email | github | name
    t.string('key_hash').notNullable(); // HMAC-SHA256 (hex) — never the readable value
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.unique(['company_id', 'key_type', 'key_hash']);
  });

  await knex.schema.alterTable('contacts', (t) => {
    t.float('identity_confidence'); // 0..100, M7.5
    t.json('identity_reasons');
    t.string('employment_status').notNullable().defaultTo('unknown'); // EMPLOYMENT_STATUSES
    t.float('employment_confidence');
    t.timestamp('employment_checked_at');
    t.string('email_deliverability').notNullable().defaultTo('unknown'); // EMAIL_DELIVERABILITY — never affects trust
    t.timestamp('email_deliverability_checked_at');
    t.string('email_deliverability_provider');
  });

  await knex.schema.alterTable('job_contacts', (t) => {
    t.json('relevance_components');
  });

  await backfill(knex);
}

export async function backfill(knex) {
  const companies = new Map();
  for (const c of await knex('companies').select('id', 'domain', 'website')) companies.set(c.id, (c.domain || hostOf(c.website) || '').toLowerCase().replace(/^www\./, ''));

  const sources = await knex('contact_sources').orderBy('id');
  const contacts = await knex('contacts as k').join('companies as c', 'c.id', 'k.company_id').select('k.*', 'c.name as company_name').orderBy('k.id');
  const contactById = new Map(contacts.map((k) => [k.id, k]));
  const byContact = new Map();
  for (const s of sources) {
    s.origin = legacyOrigin(s, companies.get(contactById.get(s.contact_id)?.company_id) || '');
    await knex('contact_sources').where({ id: s.id }).update({ origin: s.origin });
    if (!byContact.has(s.contact_id)) byContact.set(s.contact_id, []);
    byContact.get(s.contact_id).push(s);
  }

  for (const c of contacts) {
    const srcs = byContact.get(c.id) || [];
    const manual = srcs.find((s) => s.source_type === 'manual');
    // The earliest source that lists a field is the best guess for where the kept value came from (pre-M7 merges only
    // filled blanks). It stays a guess: the observation is marked backfilled and its trust is capped.
    const firstFor = (field) => srcs.find((s) => parseList(s.fields_supported).includes(field)) || (field === 'full_name' || field === 'company' ? srcs[0] : null);
    const rows = [];
    const add = (field, value, src, origin, trust, extra = {}) =>
      rows.push({
        contact_id: c.id,
        field,
        value: String(value),
        // LinkedIn: the contact's stored canonical profile key (same as utils/normalize.js#normalizeLinkedInProfile).
        normalized_value: field === 'linkedin_url' && c.linkedin_url_normalized ? c.linkedin_url_normalized : norm(field, value),
        source_id: src?.id ?? null,
        origin,
        trust,
        state: 'active',
        backfilled: true,
        first_observed_at: src?.retrieved_at || c.created_at,
        last_observed_at: src?.retrieved_at || c.created_at,
        times_observed: 1,
        ...extra,
      });

    for (const field of [...BACKFILL_FIELDS, 'company']) {
      const value = field === 'company' ? c.company_name : c[field];
      if (value === null || value === undefined || String(value).trim() === '') continue;
      if (field === 'email') {
        const status = c.email_status || 'none';
        const src = status === 'user_confirmed' ? manual || null : srcs.find((s) => s.source_url && s.source_url === c.email_source_url && parseList(s.fields_supported).includes('email')) || firstFor('email');
        const origin = status === 'user_confirmed' ? 'user' : src ? src.origin : 'legacy';
        add('email', value, src, origin, EMAIL_STATUS_TO_TRUST[status] || 'inferred', { email_status: status });
        continue;
      }
      if (isInbox(c) && !manual && (field === 'full_name' || field === 'designation')) {
        add(field, value, firstFor(field), 'inferred', 'inferred'); // a label the app wrote for a team mailbox, not an observed name
        continue;
      }
      const src = manual && parseList(manual.fields_supported).includes(field) ? manual : firstFor(field);
      const origin = src ? src.origin : 'legacy';
      add(field, value, src, origin, origin === 'user' ? 'user_confirmed' : origin === 'inferred' ? 'inferred' : 'public');
    }
    for (let i = 0; i < rows.length; i += 50) await knex('contact_observations').insert(rows.slice(i, i + 50));
  }
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('contact_suppressions');
  await knex.schema.dropTableIfExists('contact_observations');
  await knex.raw('ALTER TABLE job_contacts DROP COLUMN relevance_components');
  for (const col of ['identity_confidence', 'identity_reasons', 'employment_status', 'employment_confidence', 'employment_checked_at', 'email_deliverability', 'email_deliverability_checked_at', 'email_deliverability_provider'])
    await knex.raw(`ALTER TABLE contacts DROP COLUMN ${col}`);
  await knex.raw('ALTER TABLE contact_sources DROP COLUMN origin');
}
