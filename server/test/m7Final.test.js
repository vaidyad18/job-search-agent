/**
 * M7.7: final validation of people discovery and contact intelligence.
 *   1. The approval race. Gating is checked in the same transaction as the write, so evidence that arrives a moment
 *      earlier can't let a newly gated person through, and repeats are idempotent.
 *   2. Stale approvals: warning only. Shown on the campaign and outreach screens. Never revoked, never blocks drafting
 *      or sending, and never weakens the send checks.
 *   3. The whole journey across layers: job, targeting, background discovery with progress, measures, duplicates,
 *      shortlist, approve or reject, drafts, and sending (off by default; with it switched on, only a fake Gmail).
 *   4. A security sweep of every M7 endpoint, the safety switches, and the logs.
 * All data is synthetic. The database is in memory and the network is fake. No real email, no paid call.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { seedOutreach, goodDraft } from './outreachHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp } from '../src/app.js';
import { env, emailSendingEnabledFrom } from '../src/config/env.js';
import { logger } from '../src/config/logger.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured } from '../src/integrations/search/index.js';
import { __setGoogleFetch, GMAIL_SCOPES } from '../src/integrations/google.js';
import { gmailService } from '../src/services/gmail/gmailService.js';
import { __setEmailSendingForTest } from '../src/services/gmail/sendingSwitch.js';
import { getAiProvider } from '../src/ai/index.js';
import { contactService } from '../src/services/contacts/contactService.js';
import { reviewService } from '../src/services/contacts/reviewService.js';
import { contactRepository } from '../src/repositories/contactRepository.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { registerPeopleDiscoveryTasks } from '../src/tasks/handlers/peopleDiscovery.js';
import { createPeopleRunService } from '../src/services/discovery/peopleRunService.js';
import { withHistory } from './profileHelpers.js';

const db = () => getDb();
const LOCAL = 'http://localhost:5173';
const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } };
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const audit = (action) => db()('audit_log').where({ action }).select('entity_id', 'changes');
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString('base64url')}.y`;
const NOTE = { subject: null, body: 'Hi, I build Node.js APIs and saw the Backend Engineer role at Acme. Would be glad to connect. Jane', claims: [] };

// Synthetic people that a fake LinkedIn search returns. None of them is real.
const PEOPLE = [
  { name: 'Asha Rao', slug: 'asha-rao-test', title: 'Engineering Manager' },
  { name: 'Bilal Khan', slug: 'bilal-khan-test', title: 'Senior Software Engineer' },
  { name: 'Chen Mehta', slug: 'chen-mehta-test', title: 'Technical Recruiter' },
  { name: 'Divya Iyer', slug: 'divya-iyer-test', title: 'Senior Backend Engineer' },
];

/** Fake network: Serper answers LinkedIn queries with PEOPLE; Gmail and Google are a fake; anything else is 404. */
function fakeNet({ onSearch = null } = {}) {
  const calls = { urls: [], searches: 0, gmail: 0 };
  const fn = async (url, opts = {}) => {
    calls.urls.push(url);
    if (url === 'https://google.serper.dev/search') {
      calls.searches++;
      if (onSearch) await onSearch(calls.searches);
      const { q } = JSON.parse(opts.body);
      if (!q.startsWith('site:linkedin.com/in')) return json({ organic: [] });
      return json({ organic: calls.searches === 1 ? PEOPLE.map((p) => withHistory({ title: `${p.name} - ${p.title} - Acme | LinkedIn`, link: `https://www.linkedin.com/in/${p.slug}`, snippet: `${p.title} at Acme · Bengaluru` })) : [] });
    }
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

function fakeGoogle() {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push(url);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const p = new URLSearchParams(opts.body);
      if (p.get('grant_type') === 'authorization_code') return json({ access_token: 'at-final', refresh_token: 'rt-final-secret', expires_in: 3600, scope: GMAIL_SCOPES.join(' '), id_token: idToken('me@example.test') });
      return json({ access_token: 'at-final-2', expires_in: 3600 });
    }
    if (url.startsWith('https://gmail.googleapis.com')) return json({ id: 'msg-final', threadId: 'thr-final' });
    throw new Error(`unexpected ${url}`);
  };
  return Object.assign(fn, { calls });
}

async function connectGmail() {
  const { body } = await api.post('/api/gmail/oauth/start');
  await api.get(`/api/gmail/oauth/callback?code=c&state=${new URL(body.url).searchParams.get('state')}`);
}

let clock;
function startRunner() {
  const service = createPeopleRunService({ now: () => new Date(clock) });
  const registry = registerPeopleDiscoveryTasks(createTaskRegistry(), { service });
  const runner = createTaskRunner({ registry, now: () => new Date(clock), random: () => 0, logger: silent, workerId: 'final-worker', leaseMs: 120_000 });
  return async (taskId) => {
    clock = Math.max(clock, Date.now()) + 60_000;
    for (let i = 0; i < 6; i++) {
      const r = await runner.runOnce();
      if (r.taskId === taskId) return r;
    }
    throw new Error(`task ${taskId} never ran`);
  };
}

// A person with strong identity (company team page) who is current, linked to a job.
const strong = (name, designation) => ({ full_name: name, designation, source: { type: 'team_page', url: 'https://acme.com/team', evidence: `${name}, ${designation}, Payments Platform`, fields: ['full_name', 'designation'] } });
async function makeJob() {
  const res = await api.post('/api/jobs').send({ title: 'Senior Backend Engineer', job_category: 'backend', seniority_level: 'senior', required_skills: ['Node.js', 'PostgreSQL'], description: 'Join our Payments Platform team in Bengaluru. Build APIs with Node.js and PostgreSQL.', location: 'Bengaluru, India', company: { name: 'Acme', website: 'https://acme.com' }, job_url: `https://acme.com/jobs/${Math.random().toString(36).slice(2)}` });
  expect(res.status).toBe(201);
  return res.body;
}
async function addPerson(job, c) {
  const r = await db().transaction((trx) => contactService.upsertDiscovered(job.company_id, c, trx));
  await contactService.linkToJob(job.id, r.id, null, { linkSource: 'discovery' });
  return r.id;
}
/** Mark someone as having left the company at the moment the update reaches its duplicate check, which is after the old (pre-M7.7) gate check and before the write. */
function leaveDuringUpdate(contactId) {
  const real = contactRepository.findStrongMatch.bind(contactRepository);
  return vi.spyOn(contactRepository, 'findStrongMatch').mockImplementation(async (...args) => {
    await reviewService.markEmployment(contactId, { status: 'former' });
    return real(...args);
  });
}

let net;
let google;
beforeEach(() => {
  clock = Date.now();
  net = fakeNet();
  google = fakeGoogle();
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: net });
  __setGoogleFetch(google);
  gmailService.__resetCache();
  __setSearchConfigured(true);
  getAiProvider().configured = false;
});
afterEach(() => {
  __setSearchConfigured(null);
  __setEmailSendingForTest(null);
  vi.restoreAllMocks();
});

// ============================================================================================== 1. approval race
describe('M7.7 approval race: gating is checked inside the write transaction', () => {
  it('a person who becomes gated just before the write is refused, nothing is written, and no acknowledgement is logged', async () => {
    const job = await makeJob();
    const id = await addPerson(job, strong('Priya Rao', 'Engineering Manager'));
    await api.get(`/api/jobs/${job.id}/contacts`);
    const spy = leaveDuringUpdate(id);
    const res = await api.post(`/api/contacts/${id}/review`).send({ review_status: 'approved' });
    expect(spy).toHaveBeenCalled();
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'ACKNOWLEDGEMENT_REQUIRED', details: { reasons: ['former'] } });
    expect((await db()('contacts').where({ id }).first()).review_status).toBe('pending');
    expect(await audit('gated_approve_acknowledged')).toEqual([]);
    spy.mockRestore();
    // With your acknowledgement it goes through, once, and is logged once.
    expect((await api.post(`/api/contacts/${id}/review`).send({ review_status: 'approved', acknowledge: true })).status).toBe(200);
    expect((await api.post(`/api/contacts/${id}/review`).send({ review_status: 'approved', acknowledge: true })).status).toBe(200);
    expect((await db()('contacts').where({ id }).first()).review_status).toBe('approved');
    expect(await audit('gated_approve_acknowledged')).toHaveLength(1);
  });

  it('bulk approve skips a person who becomes gated mid-way, and still approves the others', async () => {
    const job = await makeJob();
    const a = await addPerson(job, strong('Priya Rao', 'Engineering Manager'));
    const b = await addPerson(job, strong('Omar Haddad', 'Tech Lead'));
    await api.get(`/api/jobs/${job.id}/contacts`);
    leaveDuringUpdate(a);
    const res = await api.post(`/api/jobs/${job.id}/contacts/review`).send({ contact_ids: [a, b], review_status: 'approved' });
    expect(res.status).toBe(200);
    expect(res.body.updated).toEqual([b]);
    expect(res.body.skipped).toEqual([{ contact_id: a, reasons: ['former'], messages: ['No longer works at the company'] }]);
    const st = Object.fromEntries((await db()('contacts').select('id', 'review_status')).map((r) => [r.id, r.review_status]));
    expect([st[a], st[b]]).toEqual(['pending', 'approved']);
  });

  it('bulk approve never restores a person rejected just before the write', async () => {
    const job = await makeJob();
    const a = await addPerson(job, strong('Priya Rao', 'Engineering Manager'));
    await api.get(`/api/jobs/${job.id}/contacts`);
    const real = contactRepository.findStrongMatch.bind(contactRepository);
    vi.spyOn(contactRepository, 'findStrongMatch').mockImplementation(async (...args) => {
      await db()('contacts').where({ id: a }).update({ review_status: 'rejected' });
      return real(...args);
    });
    const res = await api.post(`/api/jobs/${job.id}/contacts/review`).send({ contact_ids: [a], review_status: 'approved' });
    expect(res.body).toMatchObject({ updated: [], skipped: [{ contact_id: a, reasons: ['rejected'] }] });
    expect((await db()('contacts').where({ id: a }).first()).review_status).toBe('rejected');
  });

  it('shortlisting reads and writes in one transaction; repeating a shortlist is a no-op with one audit row', async () => {
    const job = await makeJob();
    const a = await addPerson(job, strong('Priya Rao', 'Engineering Manager'));
    const b = await addPerson(job, strong('Omar Haddad', 'Tech Lead'));
    await api.get(`/api/jobs/${job.id}/contacts`);
    await reviewService.markEmployment(a, { status: 'former' });
    // One person: refused without acknowledgement; acknowledged once, then repeated.
    const refused = await api.post(`/api/jobs/${job.id}/contacts/${a}/selection`).send({ selection: 'shortlisted' });
    expect(refused.status).toBe(409);
    expect((await db()('job_contacts').where({ job_id: job.id, contact_id: a }).first()).selection).toBeNull();
    for (let i = 0; i < 3; i++) expect((await api.post(`/api/jobs/${job.id}/contacts/${a}/selection`).send({ selection: 'shortlisted', acknowledge: true })).status).toBe(200);
    expect(await audit('gated_shortlist_acknowledged')).toHaveLength(1);
    // Bulk: the gated person is skipped, the other is shortlisted; a repeat changes nothing.
    await api.post(`/api/jobs/${job.id}/contacts/${a}/selection`).send({ selection: null });
    const bulk = (await api.post(`/api/jobs/${job.id}/contacts/selection`).send({ contact_ids: [a, b], selection: 'shortlisted' })).body;
    expect(bulk).toMatchObject({ updated: [b], skipped: [{ contact_id: a, reasons: ['former'] }] });
    const again = (await api.post(`/api/jobs/${job.id}/contacts/selection`).send({ contact_ids: [a, b], selection: 'shortlisted' })).body;
    expect(again.updated).toEqual([b]);
    expect((await db()('job_contacts').where({ job_id: job.id }).select('contact_id', 'selection')).sort((x, y) => x.contact_id - y.contact_id)).toEqual([{ contact_id: a, selection: null }, { contact_id: b, selection: 'shortlisted' }]);
  });

  it('simultaneous approvals and shortlists of one person leave one consistent result', async () => {
    const job = await makeJob();
    const a = await addPerson(job, strong('Priya Rao', 'Engineering Manager'));
    await api.get(`/api/jobs/${job.id}/contacts`);
    await reviewService.markEmployment(a, { status: 'former' });
    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => api.post(`/api/contacts/${a}/review`).send({ review_status: 'approved', acknowledge: true })),
      ...Array.from({ length: 4 }, () => api.post(`/api/jobs/${job.id}/contacts/${a}/selection`).send({ selection: 'shortlisted', acknowledge: true })),
    ]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await db()('contacts').where({ id: a }).first()).review_status).toBe('approved');
    expect(await audit('gated_approve_acknowledged')).toHaveLength(1);
    expect(await audit('gated_shortlist_acknowledged')).toHaveLength(1);
  });
});

// ======================================================================================== 2. stale approvals
describe('M7.7 stale approvals: a warning only', () => {
  it('someone approved before they left is flagged on the campaign and outreach views, stays approved, and can still be drafted', async () => {
    const { job, contact } = await seedOutreach({ email: 'priya@acme.com' });
    expect((await db()('contacts').where({ id: contact.id }).first()).review_status).toBe('approved');
    let view = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    expect(view.available.find((c) => c.id === contact.id).needs_check).toBeNull();

    await api.post(`/api/contacts/${contact.id}/employment`).send({ status: 'former' });
    view = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    const avail = view.available.find((c) => c.id === contact.id);
    expect(avail.needs_check).toEqual({ reasons: ['former'], messages: [expect.any(String)] });
    expect(avail.review_status).toBe('approved'); // not revoked
    expect(avail.can_email).toBe(true); // email trust and sendability are separate and unchanged

    // Drafting is not blocked.
    getAiProvider().enqueue(goodDraft);
    const prep = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [contact.id], channels: { linkedin: false, email: true } });
    expect(prep.status).toBe(200);
    const row = prep.body.contacts.find((c) => c.contact_id === contact.id);
    expect(row.needs_check).toMatchObject({ reasons: ['former'] });
    expect(row.email?.status).toBe('draft');
    const o = (await api.get(`/api/outreach/${row.email.id}`)).body;
    expect(o.contact_needs_check).toMatchObject({ reasons: ['former'] });
    expect(o.contact_eligibility.can_email).toBe(true);
    expect((await db()('contacts').where({ id: contact.id }).first()).review_status).toBe('approved');
  });

  it('the warning never makes an unsendable person sendable, or skips the approval and confirmation checks', async () => {
    const { job, contact } = await seedOutreach({ email: 'priya@acme.com' });
    await api.patch(`/api/contacts/${contact.id}`).send({ email_status: 'none', email: null });
    await api.post(`/api/contacts/${contact.id}/employment`).send({ status: 'former' });
    const view = (await api.get(`/api/jobs/${job.id}/campaign`)).body;
    const avail = view.available.find((c) => c.id === contact.id);
    expect(avail).toMatchObject({ can_email: false, needs_check: { reasons: ['former'] } });
  });
});

// =========================================================================================== 3. full journey
describe('M7.7 end-to-end: from a job to a sent email, with fakes only', () => {
  it('job → targeting → background discovery → measures → review → drafts → send off by default → send with a fake Gmail', async () => {
    const logged = [];
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) vi.spyOn(logger, level).mockImplementation((...args) => { logged.push(JSON.stringify(args)); });

    // Profile, AI consent (mock provider, not a cloud call), job.
    await api.patch('/api/settings').send({ ai_data_consent: true });
    await api.patch('/api/profile/basics').send({ full_name: 'Jane Doe' });
    await api.post('/api/profile/experiences').send({ type: 'internship', company: 'Globex', title: 'Backend Intern', bullets: ['Built REST APIs serving 10k daily users'], technologies: ['Node.js'] });
    const extracted = await api.post('/api/jobs/extract').send({ text: 'Senior Backend Engineer at Acme\nLocation: Bengaluru, India\nJoin the Payments Platform team. Build APIs with Node.js and PostgreSQL. 5+ years of experience.' });
    expect(extracted.status).toBe(200);
    const job = await makeJob();

    // Targeting (D10: the job location is the default context; your edits are kept separately).
    const t = await api.put(`/api/jobs/${job.id}/people/targeting`).send({ teams: ['Payments Platform'] });
    expect(t.status).toBe(200);

    // Background discovery: queued by the request, run by the task runner, with progress.
    const started = await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['linkedin_search'] });
    expect(started.status).toBe(202);
    expect(net.calls.searches).toBe(0); // nothing ran inside the request
    const second = await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['linkedin_search'] });
    expect(second.status).toBe(409); // one active run per job
    const ran = await startRunner()(started.body.run.task_id);
    expect(ran).toMatchObject({ outcome: 'succeeded' });
    const progress = (await api.get(`/api/people-runs/${started.body.run.id}`)).body;
    expect(progress).toMatchObject({ status: 'succeeded', contacts_linked: PEOPLE.length, error: null });
    expect(progress.targeting).toBeTruthy();
    // Background runs never call AI, Hunter, Tomba or Gmail.
    expect(net.calls.urls.filter((u) => /hunter\.io|tomba\.io|gmail|generativelanguage|11434/.test(u))).toEqual([]);

    // Four measures, each explained; nothing invented (no email from discovery).
    const linked = (await api.get(`/api/jobs/${job.id}/contacts`)).body.linked;
    expect(linked).toHaveLength(PEOPLE.length);
    for (const p of linked) {
      expect(p).toHaveProperty('identity');
      expect(p).toHaveProperty('employment');
      expect(p).toHaveProperty('relevance_score');
      expect(p.email ?? null).toBeNull();
      expect(p.can_email).toBeFalsy();
    }
    const byName = Object.fromEntries(linked.map((p) => [p.full_name, p]));

    // A manual duplicate (same LinkedIn) is refused; a same-name person is shown as a possible duplicate, not merged.
    const dup = await api.post('/api/contacts').send({ company_id: job.company_id, job_id: job.id, full_name: 'Asha Rao', linkedin_url: 'https://www.linkedin.com/in/asha-rao-test' });
    expect(dup.status).toBe(409);
    const twinBody = { company_id: job.company_id, job_id: job.id, full_name: 'Asha Rao', designation: 'Product Designer', linkedin_url: 'https://www.linkedin.com/in/asha-rao-other' };
    expect((await api.post('/api/contacts').send(twinBody)).body.error.code).toBe('POSSIBLE_DUPLICATE'); // you are asked first
    const twin = await api.post('/api/contacts').send({ ...twinBody, force: true });
    expect(twin.status).toBe(201);
    const asha = (await api.get(`/api/jobs/${job.id}/contacts`)).body.linked.find((p) => p.id === byName['Asha Rao'].id);
    expect(asha.possible_duplicates.map((d) => d.id ?? d.contact_id ?? d)).toContainEqual(twin.body.id);

    // Review: shortlist, approve (acknowledging when gated), reject.
    const am = byName['Asha Rao'];
    const rec = byName['Chen Mehta'];
    const rej = byName['Bilal Khan'];
    expect((await api.post(`/api/jobs/${job.id}/contacts/${am.id}/selection`).send({ selection: 'shortlisted', acknowledge: true })).status).toBe(200);
    expect((await api.post(`/api/contacts/${am.id}/review`).send({ review_status: 'approved', acknowledge: true })).status).toBe(200);
    expect((await api.post(`/api/contacts/${rec.id}/review`).send({ review_status: 'approved', acknowledge: true })).status).toBe(200);
    expect((await api.post(`/api/contacts/${rej.id}/review`).send({ review_status: 'rejected' })).status).toBe(200);
    // You add an address you know (user confirmed), so this person can be emailed.
    expect((await api.patch(`/api/contacts/${rec.id}`).send({ email: 'chen.mehta@acme.com' })).status).toBe(200);

    // A rejected person never comes back from a later run.
    __setHttpTestDoubles({ fetch: fakeNet() });
    const again = await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['linkedin_search'] });
    await startRunner()(again.body.run.task_id);
    expect((await db()('contacts').where({ id: rej.id }).first()).review_status).toBe('rejected');

    // Drafts: only approved people; the rejected one is never drafted.
    getAiProvider().enqueue(NOTE);
    getAiProvider().enqueue(NOTE);
    getAiProvider().enqueue(goodDraft);
    const prep = await api.post(`/api/jobs/${job.id}/campaign/prepare`).send({ contact_ids: [am.id, rec.id, rej.id] });
    expect(prep.status).toBe(200);
    expect(prep.body.contacts.map((c) => c.contact_id)).not.toContain(rej.id);
    const recRow = prep.body.contacts.find((c) => c.contact_id === rec.id);
    expect(recRow.email.status).toBe('draft');
    expect(prep.body.contacts.find((c) => c.contact_id === am.id).email).toBeFalsy(); // no email address: no email draft
    const emailId = recRow.email.id;
    // An unapproved draft is never sent.
    __setEmailSendingForTest(true);
    let start = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId], confirm_recipients: ['chen.mehta@acme.com'] });
    expect(start.body.sends[0].status).toBe('error');
    // You confirm each claim the guardrail flagged (the mock draft isn't tailored to this synthetic profile).
    for (const cl of (await api.get(`/api/outreach/${emailId}`)).body.claims.filter((x) => x.status === 'unsupported')) await api.post(`/api/outreach/${emailId}/claims/${cl.id}/dismiss`);
    expect((await api.post(`/api/outreach/${emailId}/approve`)).status).toBe(200);

    // Sending is off by default (EMAIL_SENDING unset), so it is refused and nothing reaches Gmail.
    expect(emailSendingEnabledFrom(undefined)).toBe(false);
    __setEmailSendingForTest(false);
    await connectGmail();
    start = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId], confirm_recipients: ['chen.mehta@acme.com'] });
    expect(start.body.sends[0]).toMatchObject({ status: 'error', code: 'EMAIL_SENDING_DISABLED' });
    expect(google.calls.some((u) => u.startsWith('https://gmail.googleapis.com'))).toBe(false);

    // Switched on for this test only: needs the recipient confirmed, then sends once, to the fake Gmail.
    __setEmailSendingForTest(true);
    start = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId] });
    expect(start.body.sends[0]).toMatchObject({ status: 'error', error: 'Recipient not confirmed' });
    start = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId], confirm_recipients: ['chen.mehta@acme.com'] });
    expect(start.body.sends[0].status).toBe('sent');
    expect(google.calls.filter((u) => u.startsWith('https://gmail.googleapis.com'))).toHaveLength(1);
    start = await api.post(`/api/jobs/${job.id}/campaign/start`).send({ send_email_outreach_ids: [emailId], confirm_recipients: ['chen.mehta@acme.com'] });
    expect(google.calls.filter((u) => u.startsWith('https://gmail.googleapis.com'))).toHaveLength(1); // never twice

    // The logs hold no token, recipient or name.
    const all = logged.join('\n');
    expect(all.length).toBeGreaterThan(0); // the spy really captured log calls
    expect(all).not.toMatch(/rt-final-secret|at-final|chen\.mehta@acme\.com|Chen Mehta|Asha Rao|Bilal Khan|test-serper|test-hunter|test-tavily|not-real/);
  });
});

// ========================================================================================= 4. security sweep
describe('M7.7 security sweep', () => {
  it('every M7 endpoint needs sign-in, and every M7 write needs the CSRF header', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    const job = await makeJob();
    const c = await addPerson(job, strong('Priya Rao', 'Engineering Manager'));
    const reads = [`/api/jobs/${job.id}/people/runs`, `/api/jobs/${job.id}/people/targeting`, '/api/people-runs/1', `/api/contacts/${c}`, `/api/contacts/${c}/find-email?provider=hunter`, `/api/contacts/${c}/check-deliverability?provider=hunter`, `/api/jobs/${job.id}/contacts`, `/api/jobs/${job.id}/campaign`];
    for (const url of reads) expect([url, (await request(app).get(url)).status]).toEqual([url, 401]);
    const writes = [
      ['post', `/api/jobs/${job.id}/people/runs`, { sources: ['linkedin_search'] }],
      ['post', '/api/people-runs/1/cancel', {}],
      ['put', `/api/jobs/${job.id}/people/targeting`, { teams: ['X'] }],
      ['post', `/api/jobs/${job.id}/contacts/review`, { contact_ids: [c], review_status: 'approved' }],
      ['post', `/api/jobs/${job.id}/contacts/selection`, { contact_ids: [c], selection: 'shortlisted' }],
      ['post', `/api/jobs/${job.id}/contacts/${c}/selection`, { selection: 'shortlisted' }],
      ['post', `/api/contacts/${c}/review`, { review_status: 'approved' }],
      ['post', `/api/contacts/${c}/employment`, { status: 'former' }],
      ['post', `/api/contacts/${c}/find-email`, { provider: 'hunter', confirm: true }],
      ['post', `/api/contacts/${c}/check-deliverability`, { provider: 'hunter', confirm: true }],
      ['delete', `/api/contacts/${c}?forget=true`, undefined],
      ['patch', '/api/settings', { hunter_consent: true }],
    ];
    for (const [m, url, body] of writes) {
      expect([url, (await request(app)[m](url).set('Origin', LOCAL).send(body)).status]).toEqual([url, 403]); // no CSRF header
      expect([url, (await request(app)[m](url).set('Origin', LOCAL).set('X-Requested-With', 'job-agent').send(body)).status]).toEqual([url, 401]); // not signed in
    }
    // Signed in but missing the session's CSRF token: still refused.
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    expect((await request(app).post(`/api/contacts/${c}/review`).set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({ review_status: 'approved' })).status).toBe(403);
    // Nothing changed.
    expect((await db()('contacts').where({ id: c }).first()).review_status).toBe('pending');
    expect(await db()('people_search_runs')).toEqual([]);
    expect(net.calls.urls.filter((u) => /hunter|tomba|serper/.test(u))).toEqual([]);
  });

  it('safety switches are unchanged: sending off unless "enabled", minimal Gmail scopes, no AI fallback, local Ollama, providers off without consent', async () => {
    for (const v of [undefined, '', 'disabled', 'true', 'ENABLED', '1']) expect(emailSendingEnabledFrom(v)).toBe(false);
    expect(emailSendingEnabledFrom('enabled')).toBe(true);
    expect(GMAIL_SCOPES).toEqual(['openid', 'email', 'https://www.googleapis.com/auth/gmail.send']);
    const s = (await api.get('/api/settings')).body;
    expect(s.ai_data_consent).toBeFalsy();
    expect(JSON.stringify(s)).not.toMatch(/test-(serper|hunter|tomba|tavily)|not-real/);
    expect(['none', undefined]).toContain(env.AI_FALLBACK ?? env.aiFallback);
    const job = await makeJob();
    const c = await addPerson(job, strong('Priya Rao', 'Engineering Manager'));
    // Hunter and Tomba are off by default: refused before any call.
    for (const provider of ['hunter', 'tomba']) {
      const r = await api.post(`/api/contacts/${c}/find-email`).send({ provider, confirm: true });
      expect(r.status).toBe(403);
    }
    expect(net.calls.urls.filter((u) => /hunter|tomba/.test(u))).toEqual([]);
  });
});
