/**
 * M7.3 — paid providers: monthly budgets and usage accounting (Tavily, Hunter, Tomba), concurrency-safe reservations,
 * month rollover, failures and refunds, per-provider consent, per-contact email finding and deliverability checks,
 * security (auth, CSRF, rate limits), redaction, and no provider access from background discovery.
 *
 * Every provider here is a fake (no network): no live Tavily, Hunter or Tomba call is made by this suite.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp, PROVIDER_ACTION_LIMIT } from '../src/app.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured, __setSearchProvider, search } from '../src/integrations/search/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { createProviderUsage, monthKey, monthResetsAt, certainlyNotCharged, RESERVATION_TTL_MS } from '../src/services/providers/providerUsage.js';
import { __setProviderKeysForTest, DEFAULT_BUDGETS } from '../src/services/providers/catalog.js';
import { logger } from '../src/config/logger.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { registerPeopleDiscoveryTasks } from '../src/tasks/handlers/peopleDiscovery.js';
import { createPeopleRunService } from '../src/services/discovery/peopleRunService.js';
import { SENDABLE_EMAIL_STATUSES } from '../src/db/enums.js';

const db = () => getDb();
const LOCAL = 'http://localhost:5173';
const KEYS = ['test-hunter-key-not-real', 'test-tomba-key-not-real', 'test-tomba-secret-not-real', 'test-tavily-key-not-real', 'test-serper'];
const app = createApp({ discoveryRunLimit: { perMinute: 10_000, perHour: 100_000 }, providerActionLimit: { perMinute: 10_000, perHour: 100_000 } });
const api = {
  get: (url) => request(app).get(url),
  post: (url) => request(app).post(url).set('X-Requested-With', 'job-agent'),
  patch: (url) => request(app).patch(url).set('X-Requested-With', 'job-agent'),
};
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } };
const timeoutError = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

/** Fake providers. Each handler gets (url, opts) and returns a Response (or throws). Records every call. */
function fakeProviders({ hunterFind, hunterVerify, tombaFind, tombaVerify, tavily, other } = {}) {
  const calls = { hunter: [], tomba: [], tavily: [], serper: [], other: [] };
  const fn = async (url, opts = {}) => {
    if (url.startsWith('https://api.hunter.io/v2/email-finder')) return (calls.hunter.push({ url, opts }), hunterFind ? hunterFind(url, opts) : json({ data: {} }));
    if (url.startsWith('https://api.hunter.io/v2/email-verifier')) return (calls.hunter.push({ url, opts }), hunterVerify ? hunterVerify(url, opts) : json({ data: { status: 'valid' } }));
    if (url.startsWith('https://api.tomba.io/v1/email-finder')) return (calls.tomba.push({ url, opts }), tombaFind ? tombaFind(url, opts) : json({ data: {} }));
    if (url.startsWith('https://api.tomba.io/v1/email-verifier')) return (calls.tomba.push({ url, opts }), tombaVerify ? tombaVerify(url, opts) : json({ data: { email: { result: 'deliverable' } } }));
    if (url === 'https://api.tavily.com/search') return (calls.tavily.push({ url, opts }), tavily ? tavily(url, opts) : json({ results: [] }));
    if (url === 'https://google.serper.dev/search') return (calls.serper.push({ url, opts }), json({ organic: [] }));
    calls.other.push(url);
    if (other) return other(url, opts);
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

async function makeJob(over = {}) {
  const res = await api.post('/api/jobs').send({ title: 'Senior Backend Engineer', job_category: 'backend', description: 'Build payment APIs in Go.', company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/1', ...over });
  expect(res.status).toBe(201);
  return res.body;
}
async function makeContact(over = {}, jobOver = {}) {
  const job = await makeJob(jobOver);
  const res = await api.post('/api/contacts').send({ full_name: 'Priya Rao', designation: 'Engineering Manager', company_id: job.company_id, job_id: job.id, ...over });
  expect(res.status).toBe(201);
  return { job, contact: res.body };
}
const usageRow = async (provider) => db()('provider_usage').where({ provider, month: monthKey(new Date()) }).first();
const consent = (patch) => api.patch('/api/settings').send(patch);
const findEmail = (id, provider = 'hunter', extra = {}) => api.post(`/api/contacts/${id}/find-email`).send({ provider, confirm: true, ...extra });
const checkDeliv = (id, provider = 'hunter') => api.post(`/api/contacts/${id}/check-deliverability`).send({ provider, confirm: true });

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeProviders() });
  getAiProvider().configured = false;
});
afterEach(() => {
  __setSearchConfigured(null);
  __setSearchProvider(null);
  __setProviderKeysForTest(null);
  vi.restoreAllMocks();
});

describe('migration', () => {
  it('adds provider_usage (unique per provider and month) and provider_reservations; reversible', async () => {
    expect(await db().schema.hasTable('provider_usage')).toBe(true);
    expect(await db().schema.hasTable('provider_reservations')).toBe(true);
    await db()('provider_usage').insert({ provider: 'tavily', month: '2026-12', updated_at: 'x' });
    await expect(db()('provider_usage').insert({ provider: 'tavily', month: '2026-12', updated_at: 'x' })).rejects.toThrow(/UNIQUE/);
    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down(); // M7.4
    await db().migrate.down(); // M7.3
    expect(await db().schema.hasTable('provider_usage')).toBe(false);
    expect(await db().schema.hasTable('provider_reservations')).toBe(false);
    expect(await db().schema.hasTable('people_search_runs')).toBe(true);
    await db().migrate.latest();
  });
});

describe('monthly usage accounting', () => {
  it('uses UTC calendar months whatever the local time zone', () => {
    expect(monthKey(new Date('2026-12-31T23:30:00-05:00'))).toBe('2027-01'); // 04:30 UTC on 1 January
    expect(monthKey(new Date('2027-01-01T00:30:00+05:30'))).toBe('2026-12'); // 19:00 UTC on 31 December
    expect(monthResetsAt(new Date('2026-12-15T10:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
    expect(monthResetsAt(new Date('2027-02-28T23:59:59Z'))).toBe('2027-03-01T00:00:00.000Z');
  });

  it('defaults: Tavily 900, Hunter 50, Tomba 25; Serper/Brave tracked without a limit; Tavily cannot be unlimited', async () => {
    expect(DEFAULT_BUDGETS).toMatchObject({ tavily: 900, hunter: 50, tomba: 25, serper: null, brave: null });
    const s = (await api.get('/api/settings')).body;
    expect(s).toMatchObject({ hunter_consent: false, tomba_consent: false, provider_budgets: { tavily: 900, hunter: 50, tomba: 25 } });
    expect((await api.patch('/api/settings').send({ provider_budgets: { tavily: null } })).status).toBe(400);
    expect((await api.patch('/api/settings').send({ provider_budgets: { tavily: -1 } })).status).toBe(400);
    const r = await api.patch('/api/settings').send({ provider_budgets: { tavily: 500 } });
    expect(r.body.provider_budgets).toMatchObject({ tavily: 500, hunter: 50, tomba: 25 }); // partial update keeps the others
    const audit = await db()('audit_log').where({ action: 'provider_budget_changed' });
    expect(JSON.parse(audit[0].changes)).toEqual({ tavily: { from: 900, to: 500 } });
  });

  it('reserves, settles with the actual charge, refunds, and reports used / reserved / remaining', async () => {
    const usage = createProviderUsage();
    await consent({ provider_budgets: { hunter: 10 } });
    const a = await usage.reserve('hunter', 1, { purpose: 'find_email' });
    const b = await usage.reserve('hunter', 0.5, { purpose: 'verify_email' });
    expect(await usage.status('hunter')).toMatchObject({ budget: 10, used: 0, reserved: 1.5, remaining: 8.5, exhausted: false });
    await usage.settle(a.id, 0); // Hunter found nothing: no charge
    await usage.settle(b.id, 0.5);
    expect(await usage.settle(b.id, 0.5)).toBe(false); // idempotent
    const c = await usage.reserve('hunter', 1);
    await usage.refund(c.id);
    expect(await usage.status('hunter')).toMatchObject({ used: 0.5, reserved: 0, remaining: 9.5, calls: 2, refunded_calls: 1 });
    expect((await db()('provider_reservations').orderBy('id')).map((r) => [r.status, r.charged])).toEqual([['settled', 0], ['settled', 0.5], ['refunded', 0]]);
  });

  it('a reservation left open by a crash is settled at its full amount (never under-counted)', async () => {
    let clock = Date.parse('2026-12-10T10:00:00Z');
    const usage = createProviderUsage({ now: () => new Date(clock) });
    await usage.reserve('tavily', 1);
    clock += RESERVATION_TTL_MS + 1000;
    expect(await usage.status('tavily')).toMatchObject({ used: 1, reserved: 0 });
    expect((await db()('provider_reservations').first()).status).toBe('expired');
  });
});

describe('concurrent reservations', () => {
  it('simultaneous reservations can never exceed the budget', async () => {
    await consent({ provider_budgets: { tavily: 5 } });
    const usage = createProviderUsage();
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => usage.reserve('tavily', 1, { purpose: 'search' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(15);
    expect(refused.every((r) => r.reason.code === 'PROVIDER_BUDGET_EXHAUSTED')).toBe(true);
    expect(await usage.status('tavily')).toMatchObject({ reserved: 5, remaining: 0, exhausted: true, blocked_calls: 15 });
  });

  it('concurrent metered calls in flight count against the budget before they finish', async () => {
    await consent({ provider_budgets: { tavily: 3 } });
    const usage = createProviderUsage();
    let release;
    const gate = new Promise((r) => (release = r));
    let started = 0;
    const call = async () => {
      started++;
      await gate;
      return { items: [] };
    };
    const settled = Promise.allSettled(Array.from({ length: 6 }, () => usage.metered('tavily', { max: 1, purpose: 'search' }, call)));
    await new Promise((r) => setTimeout(r, 50));
    release();
    const out = await settled;
    expect(started).toBe(3);
    expect(out.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(await usage.status('tavily')).toMatchObject({ used: 3, reserved: 0, calls: 3, blocked_calls: 3 });
  });
});

describe('month rollover', () => {
  it('a new UTC month starts from zero; a reservation is settled in the month it was made', async () => {
    let clock = Date.parse('2026-12-31T23:59:00Z');
    const usage = createProviderUsage({ now: () => new Date(clock) });
    await consent({ provider_budgets: { hunter: 2 } });
    await usage.settle((await usage.reserve('hunter', 1)).id, 1);
    const open = await usage.reserve('hunter', 1);
    await expect(usage.reserve('hunter', 1)).rejects.toMatchObject({ code: 'PROVIDER_BUDGET_EXHAUSTED' });
    clock = Date.parse('2027-01-01T00:00:30Z');
    expect(await usage.status('hunter')).toMatchObject({ month: '2027-01', used: 0, reserved: 0, remaining: 2 });
    await usage.settle(open.id, 1); // finished after midnight: still December's
    expect(await db()('provider_usage').where({ provider: 'hunter', month: '2026-12' }).first()).toMatchObject({ used: 2, reserved: 0 });
    expect(await usage.status('hunter')).toMatchObject({ used: 0 });
    await usage.reserve('hunter', 1);
    expect(await usage.status('hunter')).toMatchObject({ reserved: 1, remaining: 1 });
  });
});

describe('provider failures and refunds', () => {
  it('classifies failures: HTTP errors and refused connections are not charged; timeouts and unreadable answers are', () => {
    expect(certainlyNotCharged({ code: 'UPSTREAM_ERROR', details: { status: 500 } })).toBe(true);
    expect(certainlyNotCharged({ code: 'UPSTREAM_RATE_LIMITED', details: { status: 429 } })).toBe(true);
    expect(certainlyNotCharged({ code: 'UPSTREAM_UNAVAILABLE', details: { timeout: false } })).toBe(true);
    expect(certainlyNotCharged({ code: 'UPSTREAM_UNAVAILABLE', details: { timeout: true } })).toBe(false);
    expect(certainlyNotCharged({ code: 'UPSTREAM_ERROR' })).toBe(false); // 200 with invalid JSON
    expect(certainlyNotCharged(new Error('handler bug'))).toBe(false);
  });

  it('Tavily: a 500 or 429 is refunded and not retried; a timeout or invalid JSON counts one credit', async () => {
    __setSearchProvider('tavily');
    __setSearchConfigured(true);
    const responses = [() => json({ error: 'x' }, 500), () => json({ error: 'slow down' }, 429), () => { throw timeoutError(); }, () => new Response('not json', { status: 200 }), () => json({ results: [{ title: 'A', url: 'https://a.example', content: 'a' }] })];
    let i = 0;
    const net = fakeProviders({ tavily: () => responses[i++]() });
    __setHttpTestDoubles({ fetch: net });
    for (let k = 0; k < 4; k++) await expect(search.query('"Acme" engineering')).rejects.toBeTruthy();
    expect(await search.query('"Acme" engineering')).toHaveLength(1);
    expect(net.calls.tavily).toHaveLength(5); // one request per query: no automatic retries
    expect(await usageRow('tavily')).toMatchObject({ used: 3, reserved: 0, calls: 3, refunded_calls: 2 });
  });

  it('Hunter: a failed lookup is refunded, says so, and stores nothing', async () => {
    await consent({ hunter_consent: true });
    __setHttpTestDoubles({ fetch: fakeProviders({ hunterFind: () => json({ errors: [{ details: 'boom' }] }, 500) }) });
    const { contact } = await makeContact();
    const res = await findEmail(contact.id);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PROVIDER_FAILED');
    expect(await usageRow('hunter')).toMatchObject({ used: 0, refunded_calls: 1 });
    expect((await db()('contacts').where({ id: contact.id }).first()).email).toBeNull();
    const audit = await db()('audit_log').where({ action: 'provider_find_email' });
    expect(JSON.parse(audit[0].changes)).toEqual({ provider: 'hunter', outcome: 'failed', error_code: 'UPSTREAM_ERROR' });
  });
});

describe('Tavily budget in discovery', () => {
  const tavilyPeople = (url, opts) => {
    const { query } = JSON.parse(opts.body);
    const n = Number(query.length % 97);
    return json({ results: [{ title: `Person Number${String.fromCharCode(65 + (n % 26))}${String.fromCharCode(97 + (n % 23))} - Software Engineer - Acme | LinkedIn`, url: `https://www.linkedin.com/in/p${n}`, content: 'Software Engineer at Acme' }] });
  };

  it('stops paid search at the budget, says why, and finishes with the free sources (no paid fallback)', async () => {
    __setSearchProvider('tavily');
    __setSearchConfigured(true);
    await consent({ provider_budgets: { tavily: 3 } });
    const net = fakeProviders({ tavily: tavilyPeople });
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob({ description: 'Questions? Write to careers@acme.com. Join the payments team.' });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['job_posting', 'linkedin_search', 'web_search', 'email_search'] });
    expect(res.status).toBe(200);
    expect(net.calls.tavily).toHaveLength(3);
    expect(net.calls.serper).toHaveLength(0); // never switches to another provider
    const li = res.body.results.find((r) => r.source === 'linkedin_search');
    expect(li.notes.join(' ')).toMatch(/Search skipped: The monthly Tavily budget is used up \(3 of 3 credits\)/);
    expect(res.body.results.find((r) => r.source === 'job_posting').status).toBe('ok');
    const es = res.body.results.find((r) => r.source === 'email_search');
    expect(es.notes.join(' ')).toMatch(/Search skipped/);
    expect(await usageRow('tavily')).toMatchObject({ used: 3, reserved: 0, calls: 3 });
    expect((await usageRow('tavily')).blocked_calls).toBeGreaterThan(0);

    const src = (await api.get('/api/discovery/sources')).body;
    expect(src.search).toMatchObject({ provider: 'tavily', available: false, usage: { budget: 3, used: 3, remaining: 0, exhausted: true } });
    expect(src.search.message).toMatch(/budget is used up/);
    expect(src.providers.find((p) => p.name === 'tavily')).toMatchObject({ selected: true, available: false, blocked_reason: 'budget_exhausted' });
  });

  it('two background runs at the same time share the budget and cannot exceed it', async () => {
    __setSearchProvider('tavily');
    __setSearchConfigured(true);
    await consent({ provider_budgets: { tavily: 5 } });
    const net = fakeProviders({ tavily: tavilyPeople });
    __setHttpTestDoubles({ fetch: net });
    const jobs = [await makeJob(), await makeJob({ title: 'Platform Engineer', job_url: 'https://acme.com/jobs/2' })];
    const runs = [];
    for (const j of jobs) runs.push((await api.post(`/api/jobs/${j.id}/people/runs`).send({ sources: ['linkedin_search'] })).body.run);
    // Run both handlers concurrently (as two workers would).
    const service = createPeopleRunService();
    await Promise.all(runs.map((r) => service.runTask({ run_id: r.id }, { taskId: r.task_id })));
    expect(net.calls.tavily).toHaveLength(5);
    expect(await usageRow('tavily')).toMatchObject({ used: 5, reserved: 0 });
    for (const r of runs) expect((await api.get(`/api/people-runs/${r.id}`)).body.status).toBe('succeeded');
  });
});

describe('Hunter and Tomba consent', () => {
  it('off by default: the action is refused (403) and nothing is sent', async () => {
    const net = fakeProviders();
    __setHttpTestDoubles({ fetch: net });
    const { contact } = await makeContact({ email: 'priya@acme.com' });
    for (const [res, provider] of [[await findEmail(contact.id, 'hunter'), 'hunter'], [await findEmail(contact.id, 'tomba'), 'tomba'], [await checkDeliv(contact.id, 'hunter'), 'hunter']]) {
      expect(res.status, provider).toBe(403);
      expect(res.body.error.code).toBe('PROVIDER_CONSENT_REQUIRED');
    }
    expect(net.calls.hunter).toEqual([]);
    expect(net.calls.tomba).toEqual([]);
    expect(await db()('provider_reservations')).toEqual([]);
  });

  it('is per provider, audit-logged, and revoking takes effect immediately', async () => {
    const net = fakeProviders({ hunterFind: () => json({ data: {} }) });
    __setHttpTestDoubles({ fetch: net });
    const { contact } = await makeContact();
    await consent({ hunter_consent: true });
    expect((await findEmail(contact.id, 'hunter')).status).toBe(200);
    expect((await findEmail(contact.id, 'tomba')).status).toBe(403); // Hunter's consent doesn't cover Tomba
    await consent({ hunter_consent: false });
    const res = await findEmail(contact.id, 'hunter');
    expect(res.status).toBe(403);
    expect(net.calls.hunter).toHaveLength(1);
    await consent({ tomba_consent: true });
    await consent({ tomba_consent: true }); // no change: not logged again
    const audit = (await db()('audit_log').where({ action: 'consent_changed' }).orderBy('id')).map((a) => JSON.parse(a.changes));
    expect(audit).toEqual([{ hunter_consent: { from: false, to: true } }, { hunter_consent: { from: true, to: false } }, { tomba_consent: { from: false, to: true } }]);
  });

  it('needs the API key as well (403, nothing sent), with a clear explanation', async () => {
    __setProviderKeysForTest({ hunter: false });
    const net = fakeProviders();
    __setHttpTestDoubles({ fetch: net });
    await consent({ hunter_consent: true });
    const { contact } = await makeContact();
    const res = await findEmail(contact.id);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED' });
    expect(res.body.error.message).toMatch(/set HUNTER_API_KEY in server\/\.env/);
    expect(net.calls.hunter).toEqual([]);
    const hunter = (await api.get('/api/discovery/sources')).body.providers.find((p) => p.name === 'hunter');
    expect(hunter).toMatchObject({ key_configured: false, consent: true, available: false, blocked_reason: 'no_key' });
  });
});

describe('per-contact email finding', () => {
  it('previews exactly what would be sent, then sends only first name, last name and domain', async () => {
    await consent({ hunter_consent: true });
    const net = fakeProviders({ hunterFind: () => json({ data: { email: 'priya.rao@acme.com', score: 91, sources: [{ uri: 'https://acme.com/team' }], verification: { status: 'valid' } } }) });
    __setHttpTestDoubles({ fetch: net });
    const { contact } = await makeContact({ full_name: 'Priya K. Rao', notes: 'met at a meetup', linkedin_url: 'https://www.linkedin.com/in/priya-rao' });
    const pv = (await api.get(`/api/contacts/${contact.id}/find-email?provider=hunter`)).body;
    expect(pv).toMatchObject({ provider: 'hunter', action: 'find_email', sends: { first_name: 'Priya', last_name: 'Rao', domain: 'acme.com' }, cost: 1, available: true, current: null });
    expect(pv.result_note).toMatch(/stored as Public/);
    expect(net.calls.hunter).toEqual([]); // the preview made no call
    expect((await api.post(`/api/contacts/${contact.id}/find-email`).send({ provider: 'hunter' })).status).toBe(400); // confirmation required

    const res = await findEmail(contact.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ outcome: 'found', stored_as: 'public_unverified', shown: 'shown' });
    const sent = new URL(net.calls.hunter[0].url);
    expect([...sent.searchParams.keys()].sort()).toEqual(['domain', 'first_name', 'last_name']);
    expect(Object.fromEntries(sent.searchParams)).toEqual({ domain: 'acme.com', first_name: 'Priya', last_name: 'Rao' });
    expect(net.calls.hunter[0].opts.body).toBeUndefined();

    // Provenance: a data-provider source, Public trust, never Verified or User-confirmed, not sendable.
    const c = res.body.contact;
    expect(c).toMatchObject({ email: 'priya.rao@acme.com', email_status: 'public_unverified', can_email: false });
    expect(SENDABLE_EMAIL_STATUSES).not.toContain(c.email_status);
    expect(c.fields.email).toMatchObject({ value: 'priya.rao@acme.com', trust: 'public', user_confirmed: false });
    expect(c.fields.email.shown.sources[0]).toMatchObject({ origin: 'data_provider', source_url: 'https://acme.com/team' });
    expect(await usageRow('hunter')).toMatchObject({ used: 1, calls: 1 });
    const audit = JSON.parse((await db()('audit_log').where({ action: 'provider_find_email' }).first()).changes);
    expect(audit).toEqual({ provider: 'hunter', outcome: 'found', stored_as: 'public_unverified', shown: 'shown', deliverability: 'deliverable', credits: 1 });
  });

  it('keeps the verification Hunter includes with a found email, so checking again is announced as a repeat', async () => {
    await consent({ hunter_consent: true });
    __setHttpTestDoubles({ fetch: fakeProviders({ hunterFind: () => json({ data: { email: 'priya.rao@acme.com', sources: [], verification: { status: 'accept_all' } } }) }) });
    const { contact } = await makeContact();
    const res = await findEmail(contact.id);
    expect(res.body).toMatchObject({ outcome: 'found', stored_as: 'inferred', deliverability: 'risky', contact: { can_email: false } });
    const row = await db()('contacts').where({ id: contact.id }).first();
    expect(row).toMatchObject({ email_deliverability: 'risky', email_deliverability_provider: 'hunter', email_status: 'inferred' });
    expect(row.email_deliverability_checked_at).toBeTruthy();
    expect(await usageRow('hunter')).toMatchObject({ used: 1, calls: 1 }); // nothing extra for the verification
    expect((await api.get(`/api/contacts/${contact.id}/check-deliverability?provider=hunter`)).body.result_note).toMatch(/^Already checked on \d{4}-\d\d-\d\d by Hunter\.io: risky\. Checking again may cost credits\./);
  });

  it('a verification of an address that is only an alternative never touches the shown address', async () => {
    await consent({ hunter_consent: true });
    __setHttpTestDoubles({ fetch: fakeProviders({ hunterFind: () => json({ data: { email: 'other@acme.com', sources: [], verification: { status: 'invalid' } } }) }) });
    const { contact } = await makeContact({ email: 'priya@acme.com', email_status: 'user_confirmed' });
    expect((await findEmail(contact.id)).body).toMatchObject({ shown: 'alternative', deliverability: null });
    expect(await db()('contacts').where({ id: contact.id }).first()).toMatchObject({ email: 'priya@acme.com', email_deliverability: 'unknown', email_deliverability_provider: null });
  });

  it('a pattern guess is stored as Inferred; "not found" costs nothing', async () => {
    await consent({ hunter_consent: true, tomba_consent: true });
    __setHttpTestDoubles({ fetch: fakeProviders({ hunterFind: () => json({ data: { email: 'p.rao@acme.com', sources: [] } }), tombaFind: () => json({ data: { email: null } }) }) });
    const { contact } = await makeContact();
    expect((await findEmail(contact.id, 'hunter')).body).toMatchObject({ outcome: 'found', stored_as: 'inferred', contact: { email_status: 'inferred', can_email: false } });
    const t = await findEmail(contact.id, 'tomba');
    expect(t.body).toMatchObject({ outcome: 'not_found' });
    expect(await usageRow('tomba')).toMatchObject({ used: 0, calls: 1 });
  });

  it('never replaces an email you confirmed (or a stronger one): the result is kept as an alternative', async () => {
    await consent({ hunter_consent: true });
    __setHttpTestDoubles({ fetch: fakeProviders({ hunterFind: () => json({ data: { email: 'other@acme.com', sources: [{ uri: 'https://acme.com/x' }], verification: { status: 'valid' } } }) }) });
    const { contact } = await makeContact({ email: 'priya@acme.com', email_status: 'user_confirmed' });
    const before = await db()('contacts').where({ id: contact.id }).first();
    const res = await findEmail(contact.id);
    expect(res.body).toMatchObject({ outcome: 'found', shown: 'alternative' });
    const c = res.body.contact;
    expect(c).toMatchObject({ email: 'priya@acme.com', email_status: 'user_confirmed', can_email: before.email_status === 'user_confirmed' ? c.can_email : false });
    expect(c.fields.email.alternatives.map((a) => a.value)).toContain('other@acme.com');
  });

  it('refuses when the monthly budget is used up (409) without calling the provider', async () => {
    await consent({ hunter_consent: true, provider_budgets: { hunter: 1 } });
    const net = fakeProviders({ hunterFind: () => json({ data: { email: 'priya@acme.com', sources: [{ uri: 'https://acme.com/x' }] } }) });
    __setHttpTestDoubles({ fetch: net });
    const { contact } = await makeContact();
    expect((await findEmail(contact.id)).status).toBe(200);
    const res = await findEmail(contact.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PROVIDER_BUDGET_EXHAUSTED');
    expect(net.calls.hunter).toHaveLength(1);
    const pv = (await api.get(`/api/contacts/${contact.id}/find-email?provider=hunter`)).body;
    expect(pv).toMatchObject({ available: false, blocked_reason: 'budget_exhausted' });
    // A verification (0.5) doesn't fit either.
    expect((await api.get(`/api/contacts/${contact.id}/check-deliverability?provider=hunter`)).body.blocked_reason).toBe('budget_exhausted');
  });

  it('needs a two-part name and the company domain (422, nothing sent)', async () => {
    await consent({ hunter_consent: true });
    const net = fakeProviders();
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob({ company: { name: 'Nodomain Ltd' }, job_url: null });
    const c = (await api.post('/api/contacts').send({ full_name: 'Madonna', company_id: job.company_id })).body;
    const res = await findEmail(c.id);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/first and last name/);
    expect(res.body.error.message).toMatch(/domain/);
    expect(net.calls.hunter).toEqual([]);
  });
});

describe('deliverability checks', () => {
  it('Tomba checks are off unless your plan includes verifications: refused before anything is sent', async () => {
    await consent({ tomba_consent: true });
    const net = fakeProviders();
    __setHttpTestDoubles({ fetch: net });
    const { contact } = await makeContact({ email: 'priya@acme.com' });
    const pv = (await api.get(`/api/contacts/${contact.id}/check-deliverability?provider=tomba`)).body;
    expect(pv).toMatchObject({ available: false, blocked_reason: 'not_in_plan' });
    expect(pv.message).toMatch(/TOMBA_VERIFICATION=on/);
    const res = await checkDeliv(contact.id, 'tomba');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('PROVIDER_ACTION_UNAVAILABLE');
    expect(net.calls.tomba).toEqual([]);
    expect((await api.get(`/api/contacts/${contact.id}/find-email?provider=tomba`)).body.available).toBe(true); // finding still works
  });

  it('stores only the deliverability fields; never changes email status, sendability, identity, employment or relevance', async () => {
    await consent({ hunter_consent: true, tomba_consent: true });
    const net = fakeProviders({ hunterVerify: () => json({ data: { status: 'valid', result: 'deliverable' } }) });
    __setHttpTestDoubles({ fetch: net });
    const { job, contact } = await makeContact({ email: 'priya@acme.com', email_status: 'public_unverified' });
    await api.post(`/api/contacts/${contact.id}/review`).send({ review_status: 'approved' });
    await db()('contacts').where({ id: contact.id }).update({ identity_confidence: 55, employment_status: 'current', employment_confidence: 70 });
    const before = await db()('contacts').where({ id: contact.id }).first();
    const linkBefore = await db()('job_contacts').where({ job_id: job.id, contact_id: contact.id }).first();
    expect(before.email_status).toBe('public_unverified');

    const pv = (await api.get(`/api/contacts/${contact.id}/check-deliverability?provider=hunter`)).body;
    expect(pv).toMatchObject({ action: 'verify_email', sends: { email: 'priya@acme.com' }, cost: 0.5, available: true });
    const res = await checkDeliv(contact.id);
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('deliverable');
    expect(Object.fromEntries(new URL(net.calls.hunter[0].url).searchParams)).toEqual({ email: 'priya@acme.com' });

    const after = await db()('contacts').where({ id: contact.id }).first();
    expect(after).toMatchObject({ email_deliverability: 'deliverable', email_deliverability_provider: 'hunter' });
    expect(after.email_deliverability_checked_at).toBeTruthy();
    const ignore = ['email_deliverability', 'email_deliverability_checked_at', 'email_deliverability_provider', 'updated_at'];
    const strip = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !ignore.includes(k)));
    expect(strip(after)).toEqual(strip(before));
    expect(await db()('job_contacts').where({ job_id: job.id, contact_id: contact.id }).first()).toEqual(linkBefore);
    expect(res.body.contact).toMatchObject({ email_status: 'public_unverified', can_email: false });
    expect(await usageRow('hunter')).toMatchObject({ used: 0.5 });

    __setProviderKeysForTest({ tomba_verification: true }); // a paid Tomba plan
    // Tomba "undeliverable" and Hunter "unknown" (no charge) likewise touch only these fields.
    __setHttpTestDoubles({ fetch: fakeProviders({ tombaVerify: () => json({ data: { email: { result: 'undeliverable' } } }), hunterVerify: () => json({ data: { status: 'unknown' } }) }) });
    expect((await checkDeliv(contact.id, 'tomba')).body.outcome).toBe('undeliverable');
    expect((await checkDeliv(contact.id, 'hunter')).body.outcome).toBe('unknown');
    expect(await usageRow('hunter')).toMatchObject({ used: 0.5, calls: 2 });
    expect((await db()('contacts').where({ id: contact.id }).first()).email_status).toBe('public_unverified');
  });

  it('a deliverable result is cleared when the email changes, and needs an email to check', async () => {
    await consent({ hunter_consent: true });
    __setHttpTestDoubles({ fetch: fakeProviders() });
    const { contact } = await makeContact({ email: 'priya@acme.com' });
    await checkDeliv(contact.id);
    expect((await db()('contacts').where({ id: contact.id }).first()).email_deliverability).toBe('deliverable');
    await api.patch(`/api/contacts/${contact.id}`).send({ email: 'priya.rao@acme.com' });
    expect(await db()('contacts').where({ id: contact.id }).first()).toMatchObject({ email_deliverability: 'unknown', email_deliverability_provider: null });
    const { contact: noEmail } = await makeContact({ full_name: 'Ravi Kumar' }, { title: 'Platform Engineer', job_url: 'https://acme.com/jobs/9' });
    expect((await checkDeliv(noEmail.id)).status).toBe(422);
  });
});

describe('settings and provider visibility', () => {
  it('shows availability, key configured (never the key), consent, budget, usage and the reason a provider is blocked', async () => {
    const src = (await api.get('/api/discovery/sources')).body;
    const by = Object.fromEntries(src.providers.map((p) => [p.name, p]));
    expect(by.hunter).toMatchObject({ kind: 'email', key_configured: true, consent_required: true, consent: false, available: false, blocked_reason: 'no_consent', usage: { budget: 50, used: 0, remaining: 50 } });
    expect(by.hunter.message).toMatch(/Allow Hunter\.io/);
    expect(by.hunter.actions).toMatchObject({ find_email: { cost: 1, available: false }, verify_email: { cost: 0.5, available: false } });
    expect(by.tavily).toMatchObject({ kind: 'search', key_configured: true, selected: false, usage: { budget: 900 } });
    expect(by.serper).toMatchObject({ selected: true, available: true, usage: { budget: null, remaining: null } });
    expect(src.email_lookup).toBeUndefined();
    await consent({ hunter_consent: true });
    const after = (await api.get('/api/discovery/sources')).body.providers.find((p) => p.name === 'hunter');
    expect(after).toMatchObject({ consent: true, available: true, blocked_reason: null });
  });
});

describe('security and privacy', () => {
  it('provider actions need sign-in and the CSRF header; previews need sign-in', async () => {
    const authed = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    const { contact } = await makeContact();
    expect((await request(authed).post(`/api/contacts/${contact.id}/find-email`).set('Origin', LOCAL).send({ provider: 'hunter', confirm: true })).status).toBe(403);
    expect((await request(authed).post(`/api/contacts/${contact.id}/find-email`).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({ provider: 'hunter', confirm: true })).status).toBe(401);
    expect((await request(authed).post(`/api/contacts/${contact.id}/check-deliverability`).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({ provider: 'hunter', confirm: true })).status).toBe(401);
    expect((await request(authed).get(`/api/contacts/${contact.id}/find-email?provider=hunter`)).status).toBe(401);
    const s = await signIn(authed, { origin: LOCAL, cookieName: 'jsa_session' });
    expect((await s.get(`/api/contacts/${contact.id}/find-email?provider=hunter`)).status).toBe(200);
    // Signed in, without the CSRF token: refused.
    const noToken = await request(authed).post(`/api/contacts/${contact.id}/find-email`).set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({ provider: 'hunter', confirm: true });
    expect(noToken.status).toBe(403);
    expect(await db()('provider_reservations')).toEqual([]);
  });

  it('provider actions are rate limited (default 10/min, 60/h); previews are not', async () => {
    expect(PROVIDER_ACTION_LIMIT).toEqual({ perMinute: 10, perHour: 60 });
    const limited = createApp({ providerActionLimit: { perMinute: 2, perHour: 100 } });
    const c = { post: (u) => request(limited).post(u).set('X-Requested-With', 'job-agent'), get: (u) => request(limited).get(u) };
    await consent({ hunter_consent: true });
    const { contact } = await makeContact({ email: 'priya@acme.com' });
    expect((await c.post(`/api/contacts/${contact.id}/find-email`).send({ provider: 'hunter', confirm: true })).status).toBe(200);
    expect((await c.post(`/api/contacts/${contact.id}/check-deliverability`).send({ provider: 'hunter', confirm: true })).status).toBe(200);
    const over = await c.post(`/api/contacts/${contact.id}/find-email`).send({ provider: 'hunter', confirm: true });
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('RATE_LIMITED');
    for (let i = 0; i < 5; i++) expect((await c.get(`/api/contacts/${contact.id}/find-email?provider=hunter`)).status).toBe(200);
  });

  it('no API key or personal detail appears in API responses, the audit log or provider-error logs', async () => {
    const warn = vi.spyOn(logger, 'warn');
    await consent({ hunter_consent: true, tomba_consent: true });
    __setHttpTestDoubles({ fetch: fakeProviders({ hunterFind: () => json({ errors: [{ details: 'priya / acme.com failed' }] }, 500), tombaFind: () => json({ data: { email: 'priya.rao@acme.com', sources: [] } }) }) });
    const { contact } = await makeContact({ email: 'priya@acme.com' });
    const bodies = [
      (await api.get('/api/settings')).body,
      (await api.get('/api/integrations/status')).body,
      (await api.get('/api/discovery/sources')).body,
      (await api.get(`/api/contacts/${contact.id}/find-email?provider=tomba`)).body,
      (await findEmail(contact.id, 'hunter')).body,
      (await findEmail(contact.id, 'tomba')).body,
      (await checkDeliv(contact.id, 'tomba')).body,
    ];
    const text = JSON.stringify(bodies);
    for (const k of KEYS) expect(text).not.toContain(k);
    expect(JSON.stringify(bodies[4])).not.toMatch(/priya|acme\.com/i); // the provider error is not echoed back
    const audit = JSON.stringify(await db()('audit_log').whereIn('action', ['provider_find_email', 'provider_check_deliverability', 'consent_changed']));
    expect(audit).not.toMatch(/priya|rao|acme/i);
    const logged = JSON.stringify(warn.mock.calls);
    for (const k of KEYS) expect(logged).not.toContain(k);
    expect(logged).not.toMatch(/priya|acme\.com/i);
    const reservations = JSON.stringify(await db()('provider_reservations'));
    expect(reservations).not.toMatch(/priya|acme/i);
  });

  it('the background discovery task never calls Hunter or Tomba, even with their consent and budget', async () => {
    await consent({ hunter_consent: true, tomba_consent: true, ai_contact_consent: true });
    const net = fakeProviders();
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob({ description: 'Contact Priya Rao, Engineering Manager, at careers@acme.com' });
    await api.post('/api/contacts').send({ full_name: 'Ravi Kumar', company_id: job.company_id, job_id: job.id });
    const run = (await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['job_posting', 'linkedin_search', 'team_page', 'blog', 'github', 'web_search', 'email_search'] })).body.run;
    let clock = Date.now() + 60_000;
    const runner = createTaskRunner({ registry: registerPeopleDiscoveryTasks(createTaskRegistry(), { service: createPeopleRunService({ now: () => new Date(clock) }) }), now: () => new Date(clock), logger: silent, workerId: 't' });
    expect(await runner.runOnce()).toMatchObject({ taskId: run.task_id, outcome: 'succeeded' });
    expect(net.calls.hunter).toEqual([]);
    expect(net.calls.tomba).toEqual([]);
    expect(await db()('provider_reservations').whereIn('provider', ['hunter', 'tomba'])).toEqual([]);
    // The compatibility endpoint doesn't either, even if asked.
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['job_posting'], email_lookup: true });
    expect(res.body.results.find((r) => r.source === 'email_lookup').notes[0]).toMatch(/Find email/);
    expect(net.calls.hunter).toEqual([]);
    expect(net.calls.tomba).toEqual([]);
  });

  it('import graph: background tasks cannot reach the email providers or the per-contact provider actions', () => {
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
    const roots = ['tasks/index.js', 'tasks/runner.js', ...fs.readdirSync(path.join(SRC, 'tasks/handlers')).map((f) => `tasks/handlers/${f}`)];
    const seen = new Map();
    const queue = roots.map((r) => [path.join(SRC, r), null]);
    while (queue.length) {
      const [file, parent] = queue.shift();
      if (seen.has(file)) continue;
      seen.set(file, parent);
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
        const target = path.resolve(path.dirname(file), m[1] || m[2]);
        if (fs.existsSync(target)) queue.push([target, file]);
      }
    }
    // The search meter is reachable (search queries are budgeted); the email providers are not.
    expect([...seen.keys()].some((f) => f.endsWith(path.join('providers', 'providerUsage.js')))).toBe(true);
    const chain = (f) => {
      const out = [];
      for (let c = f; c; c = seen.get(c)) out.unshift(path.relative(SRC, c));
      return out.join(' → ');
    };
    const forbidden = [...seen.keys()].filter((f) => /integrations[\\/]emailProviders[\\/]|contacts[\\/]contactEmailService\.js$|services[\\/](gmail|outreach|followups|campaigns)[\\/]/.test(f));
    expect(forbidden.map(chain)).toEqual([]);
  });
});
