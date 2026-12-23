import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { getAiProvider } from '../src/ai/index.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { search, __setSearchProvider, __setSearchConfigured } from '../src/integrations/search/index.js';
import { searchProviderFrom } from '../src/config/env.js';
import { contactService, emailEligibility } from '../src/services/contacts/contactService.js';
import { evidence, chooseValue, identityKeys } from '../src/services/contacts/evidence.js';
import { deriveOrigin, fieldTrust, emailObservation } from '../src/services/contacts/trust.js';
import { SENDABLE_EMAIL_STATUSES } from '../src/db/enums.js';

const db = () => getDb();
const ACME = { domain: 'acme.com', website: 'https://acme.com' };
const html = (b) => new Response(b, { headers: { 'content-type': 'text/html' } });
const MIGRATION = '20261222000014_contact_evidence.js';

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: async (url) => (url.endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response('nf', { status: 404 })) });
});

async function company() {
  const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', description: 'Build APIs in Go.', company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/1' });
  return { job, companyId: job.company_id };
}
const cand = (over = {}, source = {}) => ({ full_name: 'Priya Rao', designation: 'Engineering Manager', source: { type: 'team_page', url: 'https://acme.com/team', evidence: 'Priya Rao, Engineering Manager', fields: ['full_name', 'designation'], ...source }, ...over });
const upsert = (companyId, c) => db().transaction((trx) => contactService.upsertDiscovered(companyId, c, trx));

// ---------------------------------------------------------------------------------------------------------------
describe('M7.1 trust rules (unit)', () => {
  it('derives origin: company claims need the job posting or the company host; weaker claims are kept', () => {
    expect(deriveOrigin({ type: 'job_posting', url: 'https://boards.greenhouse.io/acme/1' }, ACME)).toBe('company_controlled');
    expect(deriveOrigin({ type: 'team_page', url: 'https://acme.com/team' }, ACME)).toBe('company_controlled');
    expect(deriveOrigin({ type: 'team_page', url: 'https://eng.acme.com/people' }, ACME)).toBe('company_controlled');
    expect(deriveOrigin({ type: 'team_page', url: 'https://acme-fan-site.io/team' }, ACME)).toBe('third_party'); // redirected off-domain
    expect(deriveOrigin({ type: 'search_api', origin: 'company_controlled', url: 'https://other.io/x' }, ACME)).toBe('third_party');
    expect(deriveOrigin({ type: 'company_website', origin: 'search_snippet', url: 'https://acme.com/careers' }, ACME)).toBe('search_snippet');
    expect(deriveOrigin({ type: 'search_api', url: 'https://www.linkedin.com/in/x' }, ACME)).toBe('search_snippet');
    expect(deriveOrigin({ type: 'search_api', url: 'https://conf.example/talks' }, ACME)).toBe('third_party');
    expect(deriveOrigin({ type: 'github', url: 'https://github.com/x' }, ACME)).toBe('self_published');
    expect(deriveOrigin({ type: 'manual' }, ACME)).toBe('user');
    expect(deriveOrigin({ type: 'search_api', origin: 'user', url: 'https://x.io' }, ACME)).toBe('third_party'); // only a manual source speaks for you
  });

  it('gives each field its own trust; a source can only lower an email, never raise it', () => {
    expect(fieldTrust('designation', 'company_controlled', 'EM', ACME)).toBe('verified');
    expect(fieldTrust('designation', 'search_snippet', 'EM', ACME)).toBe('public');
    expect(fieldTrust('designation', 'inferred', 'EM', ACME)).toBe('inferred');
    expect(fieldTrust('email', 'company_controlled', 'p@acme.com', ACME)).toBe('verified');
    expect(fieldTrust('email', 'company_controlled', 'p@gmail.com', ACME)).toBe('public'); // off the company's domain
    expect(emailObservation('data_provider', 'p@acme.com', 'verified_public', ACME)).toEqual({ trust: 'public', email_status: 'public_unverified' });
    expect(emailObservation('data_provider', 'p@acme.com', 'inferred', ACME)).toEqual({ trust: 'inferred', email_status: 'inferred' });
    expect(emailObservation('company_controlled', 'p@acme.com', 'public_unverified', ACME)).toEqual({ trust: 'public', email_status: 'public_unverified' });
    expect(emailObservation('search_snippet', 'p@acme.com', 'verified_public', ACME).email_status).toBe('public_unverified');
    // Only these two statuses are sendable — unchanged by M7.1.
    expect(SENDABLE_EMAIL_STATUSES).toEqual(['verified_public', 'user_confirmed']);
  });

  const o = (id, value, extra = {}) => ({ id, field: 'designation', value, normalized_value: value.toLowerCase(), state: 'active', origin: 'third_party', trust: 'public', backfilled: 0, last_observed_at: `2026-12-0${id}`, source_type: 'search_api', source_url: `https://site${id}.io/p`, ...extra });

  it('resolves: your value wins; then trust; then independent sources; then recency', () => {
    expect(chooseValue('designation', [o(1, 'EM', { trust: 'verified', origin: 'company_controlled' }), o(2, 'Director', { origin: 'user', trust: 'user_confirmed' })]).chosen.value).toBe('Director');
    expect(chooseValue('designation', [o(1, 'EM', { trust: 'verified', origin: 'company_controlled' }), o(2, 'SDE')]).chosen.value).toBe('EM');
    expect(chooseValue('designation', [o(1, 'EM'), o(2, 'SDE')]).chosen.value).toBe('SDE'); // tie → most recent
    // Two independent sites beat one newer site.
    expect(chooseValue('designation', [o(1, 'EM'), o(2, 'EM'), o(3, 'SDE')]).chosen.value).toBe('EM');
  });

  it('does not count repeats from one source, or pages of one site, as independent evidence', () => {
    // "SDE": three pages of the same host and repeated observations → one independent source.
    const sameSite = [1, 2, 3].map((i) => o(i, 'SDE', { source_url: `https://one-site.io/page${i}`, times_observed: 5 }));
    const res = chooseValue('designation', [...sameSite, o(4, 'EM', { last_observed_at: '2026-11-01' }), o(5, 'EM', { last_observed_at: '2026-11-02' })]);
    expect(res.chosen.value).toBe('EM'); // 2 independent sites beat 1 site seen many times
    expect(res.candidates.find((c) => c.value === 'SDE').independent_sources).toBe(1);
  });

  it('keeps a backfilled value as shown and flags newer disagreeing evidence as a conflict', () => {
    const res = chooseValue('designation', [o(1, 'EM', { backfilled: 1 }), o(2, 'Director', { trust: 'verified', origin: 'company_controlled' })]);
    expect(res.chosen.value).toBe('EM');
    expect(res.conflict).toBe(true);
  });

  it('never shows a value you rejected, even when automation sees it again; identity keys are sticky', () => {
    const rejected = o(1, 'EM', { state: 'user_rejected' });
    expect(chooseValue('designation', [rejected, o(2, 'EM'), o(3, 'SDE', { last_observed_at: '2026-11-01' })]).chosen.value).toBe('SDE');
    const e = (id, v, extra = {}) => ({ ...o(id, v, extra), field: 'email', normalized_value: v });
    // The shown address stays; a better-trusted different address is only an alternative (conflict).
    const res = chooseValue('email', [e(1, 'a@acme.com'), e(2, 'b@acme.com', { trust: 'verified' })], { current: 'a@acme.com' });
    expect(res.chosen.value).toBe('a@acme.com');
    expect(res.conflict).toBe(true);
    // An empty key is filled, but never with an address another contact holds.
    expect(chooseValue('email', [e(1, 'a@acme.com'), e(2, 'b@acme.com')], { taken: (c) => c.normalized_value === 'b@acme.com' }).chosen.value).toBe('a@acme.com');
  });

  it('removed Google CSE: an old setting means "no search provider", and the provider no longer exists', async () => {
    expect(searchProviderFrom('google_cse')).toBe('none');
    expect(searchProviderFrom('')).toBe('none');
    expect(searchProviderFrom('tavily')).toBe('tavily');
    __setSearchConfigured(true);
    __setSearchProvider('google_cse');
    try {
      await expect(search.query('x')).rejects.toMatchObject({ code: 'SEARCH_NOT_CONFIGURED' });
    } finally {
      __setSearchProvider(null);
      __setSearchConfigured(null);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('M7.1 migration and backfill', () => {
  /** Seed every email status × review status on the pre-M7 schema, plus manual, inbox and LinkedIn contacts. */
  async function seedPreM7() {
    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down(); // M7.4 (people targeting)
    await db().migrate.down(); // M7.3 (provider usage)
    await db().migrate.down(); // M7.2 (people runs)
    await db().migrate.down(); // back to M5 (job matching): the schema before M7.1
    expect(await db().schema.hasTable('contact_observations')).toBe(false);
    const [companyId] = await db()('companies').insert({ name: 'Acme', normalized_name: 'acme', domain: 'acme.com', website: 'https://acme.com' });
    const statuses = ['verified_public', 'public_unverified', 'inferred', 'user_confirmed', 'none'];
    let n = 0;
    for (const email_status of statuses)
      for (const review_status of ['pending', 'approved', 'rejected']) {
        n++;
        const [id] = await db()('contacts').insert({ company_id: companyId, full_name: `Person ${n}`, normalized_name: `person ${n}`, designation: 'Engineer', email: email_status === 'none' && n % 2 ? null : `p${n}@acme.com`, email_status, review_status, verification_status: 'verified_public', email_source_url: 'https://acme.com/team' });
        await db()('contact_sources').insert({ contact_id: id, source_type: n % 3 ? 'team_page' : 'search_api', source_url: n % 3 ? 'https://acme.com/team' : 'https://www.linkedin.com/in/p' + n, evidence_snippet: 'x', fields_supported: JSON.stringify(['full_name', 'designation', 'email']) });
      }
    const [manualId] = await db()('contacts').insert({ company_id: companyId, full_name: 'Manual Person', normalized_name: 'manual person', designation: 'Tech Lead', email: 'manual@acme.com', email_status: 'user_confirmed', review_status: 'approved', verification_status: 'user_provided' });
    await db()('contact_sources').insert({ contact_id: manualId, source_type: 'manual', source_url: null, evidence_snippet: 'Added manually by you', fields_supported: JSON.stringify(['full_name', 'designation', 'email']) });
    const [inboxId] = await db()('contacts').insert({ company_id: companyId, full_name: 'Acme hiring inbox', normalized_name: 'acme hiring inbox', designation: 'Recruiting team inbox (not an individual)', email: 'careers@acme.com', email_status: 'verified_public', review_status: 'approved', verification_status: 'verified_public' });
    await db()('contact_sources').insert({ contact_id: inboxId, source_type: 'job_posting', source_url: 'https://acme.com/jobs/1', evidence_snippet: 'careers@acme.com', fields_supported: JSON.stringify(['email']) });
    const [liId] = await db()('contacts').insert({ company_id: companyId, full_name: 'Li Wei', normalized_name: 'li wei', linkedin_url: 'https://www.linkedin.com/in/Li-Wei/', linkedin_url_normalized: 'linkedin.com/in/li-wei', email_status: 'none', review_status: 'pending', verification_status: 'verified_public' });
    await db()('contact_sources').insert({ contact_id: liId, source_type: 'search_api', source_url: 'https://www.linkedin.com/in/Li-Wei/', evidence_snippet: 'Search: …', fields_supported: JSON.stringify(['full_name', 'linkedin_url']) });
    return { companyId, manualId, inboxId, liId };
  }
  const OLD_COLUMNS = ['id', 'company_id', 'full_name', 'normalized_name', 'designation', 'department', 'role_category', 'linkedin_url', 'linkedin_url_normalized', 'email', 'verification_status', 'review_status', 'github_username', 'notes', 'role_level', 'location', 'email_status', 'email_source_url', 'confidence_score', 'last_discovered_at', 'email_search_note', 'email_searched_at', 'created_at', 'updated_at'];
  const snapshot = async () => db()('contacts').select(OLD_COLUMNS).orderBy('id');

  it('preserves every existing value and proves email sendability is identical before and after', async () => {
    const { manualId } = await seedPreM7();
    const before = await snapshot();
    const sourcesBefore = await db()('contact_sources').select('id', 'contact_id', 'source_type', 'source_url', 'evidence_snippet', 'fields_supported', 'retrieved_at').orderBy('id');
    const eligBefore = before.map((c) => emailEligibility(c));
    expect(eligBefore.filter((e) => e.can_email).length).toBeGreaterThan(0); // the seed covers sendable and unsendable cases

    await db().migrate.latest();
    expect(await snapshot()).toEqual(before); // no existing contact value was rewritten
    expect(await db()('contact_sources').select('id', 'contact_id', 'source_type', 'source_url', 'evidence_snippet', 'fields_supported', 'retrieved_at').orderBy('id')).toEqual(sourcesBefore);
    expect((await snapshot()).map((c) => emailEligibility(c))).toEqual(eligBefore);

    // Re-resolving every contact from the backfilled evidence changes nothing (fixed point): the evidence
    // reproduces the cached values, including each email's exact status.
    for (const c of before) expect(await evidence.resolve(c.id)).toEqual({});
    expect(await snapshot()).toEqual(before);
    expect((await snapshot()).map((c) => emailEligibility(c))).toEqual(eligBefore);

    // Sendability through the API is unchanged too (approved + verified/user-confirmed only).
    const api1 = (await api.get(`/api/contacts/${manualId}`)).body;
    expect(api1.can_email).toBe(true);
  });

  it('marks backfilled evidence as historical with capped trust, exact email statuses and synthetic labels', async () => {
    const { manualId, inboxId, liId } = await seedPreM7();
    await db().migrate.latest();
    const obs = await db()('contact_observations').select();
    expect(obs.length).toBeGreaterThan(0);
    expect(obs.every((o) => o.backfilled === 1)).toBe(true);
    // Non-email values from discovery sources are capped at "public" (the exact source of a merged value is uncertain).
    expect(obs.filter((o) => o.field === 'designation' && !['user', 'inferred'].includes(o.origin)).every((o) => o.trust === 'public')).toBe(true);
    // Every email keeps exactly its stored status.
    for (const c of await db()('contacts').whereNotNull('email')) {
      const e = obs.find((o) => o.contact_id === c.id && o.field === 'email');
      expect(e.email_status).toBe(c.email_status);
    }
    // Manual contact → your own values.
    expect(obs.filter((o) => o.contact_id === manualId).every((o) => o.origin === 'user' && o.trust === 'user_confirmed')).toBe(true);
    // The app's own inbox label is inferred, not observed; the mailbox email stays verified.
    const inbox = obs.filter((o) => o.contact_id === inboxId);
    expect(inbox.find((o) => o.field === 'full_name')).toMatchObject({ origin: 'inferred', trust: 'inferred' });
    expect(inbox.find((o) => o.field === 'email')).toMatchObject({ trust: 'verified', email_status: 'verified_public' });
    // LinkedIn uses the canonical profile key; sources got an origin.
    expect(obs.find((o) => o.contact_id === liId && o.field === 'linkedin_url').normalized_value).toBe('linkedin.com/in/li-wei');
    expect(await db()('contact_sources').where({ contact_id: liId }).first('origin')).toEqual({ origin: 'search_snippet' });
    expect((await db()('contact_sources').whereNull('origin')).length).toBe(0);

    // Shown to you as historical evidence, field by field.
    const { body } = await api.get(`/api/contacts/${liId}`);
    expect(body.fields.full_name).toMatchObject({ value: 'Li Wei', trust: 'public', historical: true });
    expect(body.fields.linkedin_url.shown.sources[0]).toMatchObject({ historical: true, origin: 'search_snippet' });
    expect(body.fields.company).toMatchObject({ value: 'Acme', historical: true });
  });

  it('is reversible and keeps contact data', async () => {
    await seedPreM7();
    await db().migrate.latest();
    const before = await snapshot();
    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down(); // M7.4 (people targeting)
    await db().migrate.down(); // M7.3
    await db().migrate.down(); // M7.2
    await db().migrate.down(); // M7.1
    for (const t of ['contact_observations', 'contact_suppressions']) expect(await db().schema.hasTable(t)).toBe(false);
    expect(await db().schema.hasColumn('contacts', 'employment_status')).toBe(false);
    expect(await snapshot()).toEqual(before);
    await db().migrate.latest();
    expect(Number((await db()('contact_observations').count({ n: '*' }).first()).n)).toBeGreaterThan(0);
    expect(await db()('knex_migrations').pluck('name')).toContain(MIGRATION);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('M7.1 evidence in discovery (integration)', () => {
  it('records per-field provenance; a repeated source refreshes dates but adds no independent evidence', async () => {
    const { companyId } = await company();
    const { id } = await upsert(companyId, cand({ email: 'priya@acme.com' }, { fields: ['full_name', 'designation', 'email'] }));
    await upsert(companyId, cand({ email: 'priya@acme.com' }, { fields: ['full_name', 'designation', 'email'] }));
    const rows = await db()('contact_observations').where({ contact_id: id, field: 'designation' });
    expect(rows).toHaveLength(1);
    expect(rows[0].times_observed).toBe(2);
    const { body } = await api.get(`/api/contacts/${id}`);
    expect(body.fields.designation).toMatchObject({ value: 'Engineering Manager', trust: 'verified', historical: false, conflict: false });
    expect(body.fields.designation.shown).toMatchObject({ independent_sources: 1 });
    expect(body.fields.designation.shown.sources[0]).toMatchObject({ origin: 'company_controlled', source_url: 'https://acme.com/team', evidence: 'Priya Rao, Engineering Manager', times_observed: 2 });
    expect(body.fields.email).toMatchObject({ value: 'priya@acme.com', trust: 'verified' });
    expect(body.fields.company).toMatchObject({ value: 'Acme', trust: 'verified' });
    expect(body).toMatchObject({ email_status: 'verified_public', verification_status: 'verified_public' });
    for (const f of ['full_name', 'designation', 'email', 'company']) expect(body.fields[f].shown.last_observed_at).toBeTruthy();
  });

  it('a search snippet is never verified, and a stronger page source replaces a weaker title', async () => {
    const { companyId } = await company();
    const snippet = { type: 'search_api', origin: 'search_snippet', url: 'https://www.linkedin.com/in/priya', evidence: 'Priya Rao - SDE - Acme', fields: ['full_name', 'designation', 'linkedin_url'] };
    const { id } = await upsert(companyId, cand({ designation: 'SDE', linkedin_url: 'https://www.linkedin.com/in/priya' }, snippet));
    let c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c).toMatchObject({ designation: 'SDE', verification_status: 'none' });
    expect(c.fields.full_name.trust).toBe('public');
    await upsert(companyId, cand()); // company team page: "Engineering Manager"
    c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c.designation).toBe('Engineering Manager');
    expect(c.role_level).toBe('engineering_manager');
    expect(c.fields.designation.alternatives.map((a) => a.value)).toEqual(['SDE']);
  });

  it('never silently overwrites your own values with automated discovery', async () => {
    const { companyId } = await company();
    const { id } = await upsert(companyId, cand());
    await api.patch(`/api/contacts/${id}`).send({ designation: 'Director of Engineering', email: 'priya.rao@acme.com' });
    // Discovery later sees a different (company-verified) title and email.
    await upsert(companyId, cand({ designation: 'Engineering Manager II', email: 'p.rao@acme.com' }, { url: 'https://acme.com/about', fields: ['full_name', 'designation', 'email'] }));
    const c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c).toMatchObject({ designation: 'Director of Engineering', email: 'priya.rao@acme.com', email_status: 'user_confirmed' });
    expect(c.fields.designation).toMatchObject({ user_confirmed: true, trust: 'user_confirmed', conflict: false });
    expect(c.fields.designation.alternatives.map((a) => a.value)).toContain('Engineering Manager II');
    expect(c.fields.email.alternatives.map((a) => a.value)).toContain('p.rao@acme.com');
  });

  it('a value you cleared stays cleared when automation sees it again', async () => {
    const { companyId } = await company();
    const { id } = await upsert(companyId, cand());
    await api.patch(`/api/contacts/${id}`).send({ designation: null });
    await upsert(companyId, cand());
    expect((await api.get(`/api/contacts/${id}`)).body.designation).toBeNull();
  });

  it('does not switch a sendable email on discovery, and only your confirmation makes a public email sendable', async () => {
    const { companyId } = await company();
    const snippet = { type: 'company_website', origin: 'search_snippet', url: 'https://acme.com/events', evidence: 'priya@acme.com', fields: ['email'] };
    const { id } = await upsert(companyId, cand({ email: 'priya@acme.com' }, snippet));
    // M7.5: a snippet showing only an email is weak identity, so approving needs an explicit acknowledgement.
    expect((await api.post(`/api/contacts/${id}/review`).send({ review_status: 'approved' })).body.error.code).toBe('ACKNOWLEDGEMENT_REQUIRED');
    await api.post(`/api/contacts/${id}/review`).send({ review_status: 'approved', acknowledge: true });
    let c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c).toMatchObject({ email_status: 'public_unverified', can_email: false });
    // Seen again by snippets and a data provider: still not sendable.
    await upsert(companyId, cand({ email: 'priya@acme.com', email_status: 'verified_public' }, { type: 'search_api', origin: 'data_provider', url: 'https://hunter.example/x', fields: ['email'] }));
    c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c).toMatchObject({ email_status: 'public_unverified', can_email: false });
    c = (await api.patch(`/api/contacts/${id}`).send({ email_status: 'user_confirmed' })).body;
    expect(c).toMatchObject({ email_status: 'user_confirmed', can_email: true });
    expect(c.fields.email).toMatchObject({ user_confirmed: true });
    // A verified page with a different address later: the confirmed address stays.
    await upsert(companyId, cand({ email: 'priya.r@acme.com' }, { fields: ['full_name', 'email'] }));
    expect((await api.get(`/api/contacts/${id}`)).body).toMatchObject({ email: 'priya@acme.com', email_status: 'user_confirmed', can_email: true });
  });

  it('records the app\'s hiring-inbox label as inferred, while the mailbox email is verified', async () => {
    const { companyId } = await company();
    const { id } = await upsert(companyId, { full_name: 'Acme hiring inbox', designation: 'Recruiting team inbox (not an individual)', synthetic_name: true, email: 'careers@acme.com', source: { type: 'job_posting', url: 'https://acme.com/jobs/1', evidence: 'careers@acme.com', fields: ['email'] } });
    const c = (await api.get(`/api/contacts/${id}`)).body;
    expect(c.fields.full_name.trust).toBe('inferred');
    expect(c.fields.email.trust).toBe('verified');
    expect(c).toMatchObject({ email_status: 'verified_public', verification_status: 'inferred' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('M7.1 rejection and "Delete and forget"', () => {
  it('rejected people keep their status on re-discovery', async () => {
    const { companyId } = await company();
    const { id } = await upsert(companyId, cand());
    await api.post(`/api/contacts/${id}/review`).send({ review_status: 'rejected' });
    expect((await upsert(companyId, cand())).id).toBe(id);
    expect((await api.get(`/api/contacts/${id}`)).body.review_status).toBe('rejected');
  });

  it('removes readable personal data, keeps only hashed keys, and discovery no longer brings the person back', async () => {
    const { companyId, job } = await company();
    const { id } = await upsert(companyId, cand({ email: 'priya@acme.com', linkedin_url: 'https://www.linkedin.com/in/priya-rao' }, { fields: ['full_name', 'designation', 'email', 'linkedin_url'] }));
    await db()('job_contacts').insert({ job_id: job.id, contact_id: id });
    await api.post(`/api/contacts/${id}/review`).send({ review_status: 'rejected' });
    expect((await api.delete(`/api/contacts/${id}?forget=true`)).status).toBe(204);

    for (const t of ['contacts', 'contact_sources', 'contact_observations', 'job_contacts']) expect(await db()(t).where(t === 'contacts' ? { id } : { contact_id: id })).toHaveLength(0);
    const rows = await db()('contact_suppressions').select();
    expect(rows.map((r) => r.key_type).sort()).toEqual(['email', 'linkedin', 'name']);
    // Nothing readable is kept: only 64-hex HMACs, and no row contains the name, email or profile.
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.key_hash))).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/priya|acme\.com|linkedin\.com/i);
    // An unkeyed hash of the email doesn't match (the key is local and random).
    const { createHash } = await import('node:crypto');
    expect(rows.map((r) => r.key_hash)).not.toContain(createHash('sha256').update('priya@acme.com').digest('hex'));
    // The local key is never exposed by the settings API.
    expect(JSON.stringify((await api.get('/api/settings')).body)).not.toMatch(/suppression/);

    // Discovery skips the person by any of their keys, and says so.
    expect(await upsert(companyId, cand())).toMatchObject({ id: null, suppressed: true });
    expect(await upsert(companyId, cand({ full_name: 'P. Rao', email: 'PRIYA@acme.com' }, { fields: ['full_name', 'email'] }))).toMatchObject({ suppressed: true });
    expect(await db()('contacts').where({ company_id: companyId })).toHaveLength(0);
    // Another person is unaffected.
    expect((await upsert(companyId, cand({ full_name: 'Ravi Kumar' }))).created).toBe(true);
  });

  it('reports skipped people in a discovery run', async () => {
    const { companyId, job } = await company();
    const { id } = await upsert(companyId, cand({ full_name: 'Ben Ito', designation: 'Senior Software Engineer' }));
    await api.delete(`/api/contacts/${id}?forget=true`);
    __setHttpTestDoubles({ fetch: async (url) => (url === 'https://acme.com/team' ? html('<script type="application/ld+json">{"@type":"Person","name":"Ben Ito","jobTitle":"Senior Software Engineer"}</script>') : new Response('nf', { status: 404 })) });
    const { body } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['team_page'] });
    expect(body.results[0].notes.join(' ')).toMatch(/1 person\(s\) you deleted with "Delete and forget" were skipped/);
    expect(body.contacts.linked).toHaveLength(0);
  });

  it('plain delete works as before (no suppression); adding the person yourself lifts a suppression', async () => {
    const { companyId } = await company();
    const a = await upsert(companyId, cand());
    await api.delete(`/api/contacts/${a.id}`);
    expect(await db()('contact_suppressions')).toHaveLength(0);
    expect((await upsert(companyId, cand())).created).toBe(true);

    const b = await upsert(companyId, cand({ full_name: 'Ravi Kumar' }));
    await api.delete(`/api/contacts/${b.id}?forget=true`);
    expect(await upsert(companyId, cand({ full_name: 'Ravi Kumar' }))).toMatchObject({ suppressed: true });
    // Discovery and merging never lift it: repeated runs leave the hashes in place.
    expect(await upsert(companyId, cand({ full_name: 'Ravi Kumar', designation: 'EM' }))).toMatchObject({ suppressed: true });
    expect(await db()('contact_suppressions')).toHaveLength(1);
    expect(await db()('audit_log').where({ action: 'suppression_lifted' })).toHaveLength(0);
    // Only your explicit manual add lifts it, and that is audit-logged without personal data.
    const added = await api.post('/api/contacts').send({ company_id: companyId, full_name: 'Ravi Kumar' });
    expect(added.status).toBe(201);
    expect(await db()('contact_suppressions')).toHaveLength(0);
    const audit = await db()('audit_log').where({ action: 'suppression_lifted' });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity_type: 'contact', entity_id: added.body.id });
    expect(JSON.parse(audit[0].changes)).toEqual({ reason: 'manual_add', keys_lifted: 1 });
    expect(audit[0].changes).not.toMatch(/ravi/i);
    expect((await upsert(companyId, cand({ full_name: 'Ravi Kumar' }))).id).toBe(added.body.id);
  });

  it('a contact with sent emails cannot be deleted, and then no hashes are stored', async () => {
    const { companyId } = await company();
    const { id } = await upsert(companyId, cand());
    // Stand-in for the existing protection (sent emails): a row whose foreign key blocks deleting the contact.
    await db().raw('CREATE TABLE block_delete (cid INTEGER REFERENCES contacts(id))');
    await db()('block_delete').insert({ cid: id });
    const res = await api.delete(`/api/contacts/${id}?forget=true`);
    expect(res.status).toBe(409);
    expect(await db()('contact_suppressions')).toHaveLength(0);
    expect(await db()('contacts').where({ id })).toHaveLength(1);
    await db().raw('DROP TABLE block_delete');
  });

  it('identity keys cover LinkedIn, email, GitHub and name', () => {
    expect(identityKeys({ full_name: 'Priya Rao', email: 'P@Acme.com', linkedin_url: 'https://linkedin.com/in/Priya/', github_username: 'PR' }).map((k) => `${k.type}:${k.value}`)).toEqual(['linkedin:linkedin.com/in/priya', 'email:p@acme.com', 'github:pr', 'name:priya rao']);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('M7.1 AI contact processing consent (D6)', () => {
  it('is off by default; discovery sends no page text to the AI without it; turning it on is audited', async () => {
    const { job } = await company();
    expect((await api.get('/api/settings')).body.ai_contact_consent).toBe(false);
    expect((await api.get('/api/discovery/sources')).body.ai).toMatchObject({ contact_consent: false });
    const ai = getAiProvider();
    ai.configured = true;
    const page = '<h3>Ben Ito</h3><p>Senior Software Engineer at Acme, building payments APIs in Go for the platform team.</p>';
    __setHttpTestDoubles({ fetch: async (url) => (url === 'https://acme.com/team' ? html(page) : new Response('nf', { status: 404 })) });
    const before = ai.calls.length;
    const { body } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['team_page', 'job_posting'], ai_rank: true });
    expect(ai.calls.length).toBe(before); // nothing sent to the AI
    expect(body.results.map((r) => r.notes.join(' ')).join(' ')).toMatch(/AI processing of contact data is off/);

    await api.patch('/api/settings').send({ ai_contact_consent: true });
    const audit = await db()('audit_log').where({ action: 'consent_changed' });
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0].changes)).toEqual({ ai_contact_consent: { from: false, to: true } });
    ai.enqueue({ people: [{ full_name: 'Ben Ito', designation: 'Senior Software Engineer' }] });
    const { body: on } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['team_page'] });
    expect(ai.calls.length).toBe(before + 1);
    expect(on.contacts.linked.map((c) => c.full_name)).toEqual(['Ben Ito']);
  });

  it('AI ranking defaults to off when the request does not ask for it', async () => {
    const { job } = await company();
    await api.patch('/api/settings').send({ ai_contact_consent: true });
    getAiProvider().configured = true;
    __setHttpTestDoubles({ fetch: async (url) => (url === 'https://acme.com/team' ? html('<script type="application/ld+json">{"@type":"Person","name":"Ben Ito","jobTitle":"Engineer"}</script>') : new Response('nf', { status: 404 })) });
    getAiProvider().enqueue({ people: [] });
    const { body } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['team_page'] });
    expect(body.results.some((r) => r.source === 'ai_rank')).toBe(false);
  });
});
