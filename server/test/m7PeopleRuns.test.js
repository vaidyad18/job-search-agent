/**
 * M7.2 — background people-discovery runs: lifecycle, cancellation, crash recovery, one active run per job, the
 * per-job cap of 25 discovered contacts (in total), rejected and "Delete and forget" people, no AI / Hunter / Tomba in
 * the background, the compatibility endpoint, security and the import graph.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp } from '../src/app.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured } from '../src/integrations/search/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { taskRegistry } from '../src/tasks/index.js';
import { registerPeopleDiscoveryTasks } from '../src/tasks/handlers/peopleDiscovery.js';
import { createPeopleRunService, PEOPLE_TASK, INTERACTIVE_STALE_MS } from '../src/services/discovery/peopleRunService.js';
import { PEOPLE_DISCOVERY_CAP } from '../src/services/discovery/runCore.js';
import { taskRepository } from '../src/repositories/taskRepository.js';
import { withHistory } from './profileHelpers.js';

const db = () => getDb();
// This file starts many runs: its own app with a high run limit (the limit itself is tested below).
const app = createApp({ discoveryRunLimit: { perMinute: 10_000, perHour: 100_000 } });
const api = {
  get: (url) => request(app).get(url),
  post: (url) => request(app).post(url).set('X-Requested-With', 'job-agent'),
  patch: (url) => request(app).patch(url).set('X-Requested-With', 'job-agent'),
  delete: (url) => request(app).delete(url).set('X-Requested-With', 'job-agent'),
};
const LOCAL = 'http://localhost:5173';
const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } };
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

const FIRST = ['Asha', 'Bilal', 'Chen', 'Divya', 'Elena', 'Farid', 'Gita', 'Hugo'];
const LAST = ['Rao', 'Khan', 'Mehta', 'Iyer', 'Lopez', 'Nair', 'Shah', 'Bose', 'Kapoor', 'Menon'];
const person = (i) => ({ name: `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length)]}`, slug: `p-${i}` });
const li = (p, title = 'Senior Software Engineer') => withHistory({ title: `${p.name} - ${title} - Acme | LinkedIn`, link: `https://www.linkedin.com/in/${p.slug}`, snippet: `${title} at Acme` });

/**
 * Fake network: each LinkedIn search query returns the next `perQuery` people of `pool` (so a run sees pool.length
 * distinct people); `onSearch` runs on every search request (used to cancel mid-run). Records every URL.
 */
function fakeNet({ pool = [], perQuery = 10, onSearch = null, designation = () => 'Senior Software Engineer' } = {}) {
  const calls = { urls: [], searches: 0 };
  let next = 0;
  const fn = async (url, opts = {}) => {
    calls.urls.push(url);
    if (url === 'https://google.serper.dev/search') {
      calls.searches++;
      if (onSearch) await onSearch(calls.searches);
      const { q } = JSON.parse(opts.body);
      if (!q.startsWith('site:linkedin.com/in')) return json({ organic: [] });
      const items = pool.slice(next, next + perQuery).map((p) => li(p, designation(p)));
      next += perQuery;
      return json({ organic: items });
    }
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

async function makeJob(over = {}) {
  const res = await api.post('/api/jobs').send({ title: 'Senior Backend Engineer', job_category: 'backend', seniority_level: 'senior', description: 'Build payment APIs in Go.', company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/1', ...over });
  expect(res.status).toBe(201);
  return res.body;
}

let clock;
function startRunner({ leaseMs = 120_000 } = {}) {
  const service = createPeopleRunService({ now: () => new Date(clock) });
  const registry = registerPeopleDiscoveryTasks(createTaskRegistry(), { service });
  const runner = createTaskRunner({ registry, now: () => new Date(clock), random: () => 0, logger: silent, workerId: 'test-worker', leaseMs });
  const runUntil = async (taskId) => {
    clock = Math.max(clock, Date.now()) + 60_000;
    for (let i = 0; i < 6; i++) {
      const r = await runner.runOnce();
      if (r.taskId === taskId) return r;
    }
    throw new Error(`task ${taskId} never ran`);
  };
  return { runner, runUntil, service };
}

const startRun = (jobId, body = { sources: ['linkedin_search'] }) => api.post(`/api/jobs/${jobId}/people/runs`).send(body);
const discoveryLinks = async (jobId) => Number((await db()('job_contacts').where({ job_id: jobId, link_source: 'discovery' }).count({ n: '*' }).first()).n);

beforeEach(() => {
  clock = Date.now();
  __setSearchConfigured(true);
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeNet() });
  getAiProvider().configured = false;
});
afterEach(() => __setSearchConfigured(null));

describe('people_search_runs migration', () => {
  it('adds the table (linked to tasks), one-active-run index and job_contacts.link_source; backfills existing links; is reversible', async () => {
    expect(await db().schema.hasTable('people_search_runs')).toBe(true);
    expect(await db().schema.hasColumn('job_contacts', 'link_source')).toBe(true);
    const fks = await db().raw("PRAGMA foreign_key_list('people_search_runs')");
    expect(fks.map((f) => f.table).sort()).toEqual(['jobs', 'tasks']);

    // Backfill: a contact you added yourself → manual; a discovered one → discovery.
    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down(); // M7.4 (people targeting)
    await db().migrate.down(); // M7.3
    await db().migrate.down(); // M7.2
    const job = await makeJob();
    const [cMan] = await db()('contacts').insert({ company_id: job.company_id, full_name: 'Mona Manual', normalized_name: 'mona manual' });
    const [cDisc] = await db()('contacts').insert({ company_id: job.company_id, full_name: 'Dev Found', normalized_name: 'dev found' });
    await db()('contact_sources').insert([{ contact_id: cMan, source_type: 'manual' }, { contact_id: cDisc, source_type: 'search_api' }]);
    await db()('job_contacts').insert([{ job_id: job.id, contact_id: cMan }, { job_id: job.id, contact_id: cDisc }]);
    const before = await db()('job_contacts').orderBy('contact_id').select('job_id', 'contact_id', 'relevance_score');
    await db().migrate.latest();
    const rows = await db()('job_contacts').orderBy('contact_id');
    expect(rows.map((r) => [r.contact_id, r.link_source])).toEqual([[cMan, 'manual'], [cDisc, 'discovery']]);
    // Reversible, existing data untouched.
    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down(); // M7.4 (people targeting)
    await db().migrate.down(); // M7.3
    await db().migrate.down(); // M7.2
    expect(await db().schema.hasTable('people_search_runs')).toBe(false);
    expect(await db().schema.hasColumn('job_contacts', 'link_source')).toBe(false);
    expect(await db()('job_contacts').orderBy('contact_id').select('job_id', 'contact_id', 'relevance_score')).toEqual(before);
    await db().migrate.latest();
  });
});

describe('background run lifecycle', () => {
  it('queues (202), runs in the task runner with progress, links people and finishes', async () => {
    const net = fakeNet({ pool: Array.from({ length: 6 }, (_, i) => person(i)) });
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob();
    const res = await startRun(job.id);
    expect(res.status).toBe(202);
    const { run } = res.body;
    expect(run).toMatchObject({ job_id: job.id, trigger: 'background', status: 'queued', options: { sources: ['linkedin_search'], include_excluded: false } });
    expect(run.task_id).toBeTruthy();
    const task = await taskRepository.findById(run.task_id);
    expect(task).toMatchObject({ type: PEOPLE_TASK, payload: { run_id: run.id }, status: 'pending' });
    // Nothing ran inside the request.
    expect(net.calls.searches).toBe(0);
    expect((await api.get(`/api/jobs/${job.id}/contacts`)).body.linked).toEqual([]);

    const { runUntil } = startRunner();
    expect(await runUntil(run.task_id)).toMatchObject({ outcome: 'succeeded' });
    const done = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(done).toMatchObject({ status: 'succeeded', attempt: 1, contacts_created: 6, contacts_linked: 6, cap_reached: false, error: null });
    expect(done.started_at).toBeTruthy();
    expect(done.finished_at).toBeTruthy();
    expect(done.source_progress).toEqual([expect.objectContaining({ source: 'linkedin_search', status: 'ok', created: 6, linked: 6 })]);
    expect((await taskRepository.findById(run.task_id)).result).toMatchObject({ run_id: run.id, status: 'succeeded', linked: 6 });
    expect(await db()('task_runs').where({ task_id: run.task_id })).toHaveLength(1);
    expect((await api.get(`/api/jobs/${job.id}/contacts`)).body.linked).toHaveLength(6);
    expect(await discoveryLinks(job.id)).toBe(6);

    const list = (await api.get(`/api/jobs/${job.id}/people/runs`)).body;
    expect(list.items.map((r) => r.id)).toEqual([run.id]);
    expect(list.cap).toEqual({ limit: 25, discovery_links: 6 });

    // A second run merges into the same contacts (no duplicates).
    __setHttpTestDoubles({ fetch: fakeNet({ pool: Array.from({ length: 6 }, (_, i) => person(i)) }) });
    const again = (await startRun(job.id)).body.run;
    await runUntil(again.task_id);
    expect((await api.get(`/api/people-runs/${again.id}`)).body).toMatchObject({ status: 'succeeded', contacts_created: 0, contacts_linked: 0 });
    expect(Number((await db()('contacts').count({ n: '*' }).first()).n)).toBe(6);
  });

  it('is manual only: never scheduled, not queueable from POST /api/tasks, and the runner never creates one by itself', async () => {
    const def = taskRegistry.get(PEOPLE_TASK);
    expect(def).toMatchObject({ manual: false, recurring: null, retryOnInterrupt: true, maxAttempts: 2 });
    const viaTasks = await api.post('/api/tasks').send({ type: PEOPLE_TASK, payload: { run_id: 1 } });
    expect(viaTasks.status).toBeGreaterThanOrEqual(400);
    await makeJob();
    const { runner } = startRunner();
    clock += 24 * 3_600_000;
    await runner.ensureRecurring();
    await runner.runOnce();
    expect(await db()('tasks').where({ type: PEOPLE_TASK })).toEqual([]);
    expect(await db()('people_search_runs')).toEqual([]);
  });

  it('validates input: unknown job 404, unknown source 400, and no email_lookup / ai_rank options (strict)', async () => {
    expect((await startRun(9999)).status).toBe(404);
    const job = await makeJob();
    expect((await startRun(job.id, { sources: ['nope'] })).status).toBe(400);
    expect((await startRun(job.id, { sources: ['linkedin_search'], email_lookup: true })).status).toBe(400);
    expect((await startRun(job.id, { sources: ['linkedin_search'], ai_rank: true })).status).toBe(400);
    expect((await api.get('/api/people-runs/9999')).status).toBe(404);
    expect((await api.get('/api/jobs/9999/people/runs')).status).toBe(404);
    expect(await db()('people_search_runs')).toEqual([]);
  });
});

describe('one active run per job', () => {
  it('refuses a second run while one is queued or running (409), allows other jobs, and allows a new run after it ends', async () => {
    const job = await makeJob();
    const other = await makeJob({ title: 'Frontend Engineer', job_url: 'https://acme.com/jobs/2' });
    const first = (await startRun(job.id)).body.run;
    const dup = await startRun(job.id);
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'PEOPLE_RUN_ACTIVE', details: { run_id: first.id } });
    // The compatibility endpoint is covered by the same rule.
    const interactive = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(interactive.status).toBe(409);
    expect(interactive.body.error.code).toBe('PEOPLE_RUN_ACTIVE');
    expect((await startRun(other.id)).status).toBe(202);
    expect(await db()('tasks').where({ type: PEOPLE_TASK })).toHaveLength(2);

    const { runUntil } = startRunner();
    await runUntil(first.task_id);
    expect((await startRun(job.id)).status).toBe(202);
  });

  it('the database enforces it even if two requests race past the check', async () => {
    const job = await makeJob();
    const t = new Date().toISOString();
    await db()('people_search_runs').insert({ job_id: job.id, trigger: 'background', status: 'queued', created_at: t, updated_at: t });
    await expect(db()('people_search_runs').insert({ job_id: job.id, trigger: 'interactive', status: 'running', created_at: t, updated_at: t })).rejects.toThrow(/UNIQUE/);
    await db()('people_search_runs').insert({ job_id: job.id, trigger: 'background', status: 'succeeded', created_at: t, updated_at: t });
  });

  it('an interactive run is recorded and blocks a background run only while it is in progress', async () => {
    __setHttpTestDoubles({ fetch: fakeNet({ pool: [person(0)] }) });
    const job = await makeJob();
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(res.status).toBe(200);
    expect(res.body.run_id).toBeTruthy();
    expect(await api.get(`/api/people-runs/${res.body.run_id}`).then((r) => r.body)).toMatchObject({ trigger: 'interactive', status: 'succeeded', contacts_linked: 1 });
    expect((await startRun(job.id)).status).toBe(202);
  });
});

describe('cancellation', () => {
  it('a queued run is cancelled at once, with its task, and never runs', async () => {
    const net = fakeNet({ pool: [person(0)] });
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob();
    const run = (await startRun(job.id)).body.run;
    const res = await api.post(`/api/people-runs/${run.id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', cancel_requested: true });
    expect((await taskRepository.findById(run.task_id)).status).toBe('cancelled');
    const { runner } = startRunner();
    clock += 60_000;
    expect(await runner.runOnce()).toEqual({ ran: false });
    expect(net.calls.searches).toBe(0);
    // Cancelling again: already ended.
    expect((await api.post(`/api/people-runs/${run.id}/cancel`)).status).toBe(409);
    expect((await startRun(job.id)).status).toBe(202);
  });

  it('a running run stops after the current source, keeps what was saved, and ends as cancelled', async () => {
    const job = await makeJob();
    let runId;
    // Cancel while the first source (LinkedIn search) is working.
    const net = fakeNet({ pool: Array.from({ length: 3 }, (_, i) => person(i)), onSearch: async (n) => n === 1 && expect((await api.post(`/api/people-runs/${runId}/cancel`)).status).toBe(200) });
    __setHttpTestDoubles({ fetch: net });
    const run = (await startRun(job.id, { sources: ['linkedin_search', 'web_search', 'email_search'] })).body.run;
    runId = run.id;
    const { runUntil } = startRunner();
    expect(await runUntil(run.task_id)).toMatchObject({ outcome: 'succeeded' });
    const done = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(done).toMatchObject({ status: 'cancelled', cancel_requested: true, contacts_linked: 3 });
    expect(done.source_progress.map((s) => [s.source, s.status])).toEqual([['linkedin_search', 'ok'], ['web_search', 'cancelled'], ['email_search', 'cancelled']]);
    expect(await discoveryLinks(job.id)).toBe(3);
  });

  it('interactive runs and finished runs cannot be cancelled', async () => {
    const job = await makeJob();
    const t = new Date().toISOString();
    const [id] = await db()('people_search_runs').insert({ job_id: job.id, trigger: 'interactive', status: 'running', created_at: t, updated_at: t });
    const res = await api.post(`/api/people-runs/${id}/cancel`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PEOPLE_RUN_NOT_CANCELLABLE');
    expect((await api.post('/api/people-runs/9999/cancel')).status).toBe(404);
  });
});

describe('crash recovery (task-runner leases)', () => {
  it('a run whose worker died is retried after the lease expires and completes without duplicates', async () => {
    __setHttpTestDoubles({ fetch: fakeNet({ pool: Array.from({ length: 4 }, (_, i) => person(i)) }) });
    const job = await makeJob();
    const run = (await startRun(job.id)).body.run;
    clock = Math.max(clock, Date.now()) + 60_000;
    // A worker claims the task, marks the run running, then dies (no heartbeat, nothing finished).
    const claimed = await taskRepository.claimNext({ workerId: 'dead-worker', now: new Date(clock), leaseMs: 60_000 });
    expect(claimed.task.id).toBe(run.task_id);
    await db()('people_search_runs').where({ id: run.id }).update({ status: 'running', attempt: 1, started_at: new Date(clock).toISOString() });
    // While its lease is valid the run is live: no second run, and nobody else picks it up.
    expect((await startRun(job.id)).status).toBe(409);
    const { runner } = startRunner();
    expect(await runner.runOnce()).toEqual({ ran: false });

    clock += 2 * 60_000; // lease expired
    expect(await runner.recoverExpired()).toBe(1);
    const requeued = await taskRepository.findById(run.task_id);
    expect(requeued).toMatchObject({ status: 'pending', attempts: 1 });
    expect(requeued.last_error).toMatch(/Interrupted/);
    clock += 60 * 60_000; // past the backoff
    expect(await runner.runOnce()).toMatchObject({ ran: true, taskId: run.task_id, outcome: 'succeeded' });
    expect((await api.get(`/api/people-runs/${run.id}`)).body).toMatchObject({ status: 'succeeded', attempt: 2, contacts_linked: 4 });
    expect((await db()('task_runs').where({ task_id: run.task_id }).orderBy('id')).map((r) => r.status)).toEqual(['interrupted', 'succeeded']);
    expect(Number((await db()('contacts').count({ n: '*' }).first()).n)).toBe(4);
  });

  it('when no attempts remain the task fails and the run is closed as failed, so it never blocks a new run', async () => {
    const job = await makeJob();
    const run = (await startRun(job.id)).body.run;
    clock = Math.max(clock, Date.now()) + 60_000;
    await db()('tasks').where({ id: run.task_id }).update({ attempts: 1, max_attempts: 1 });
    await taskRepository.claimNext({ workerId: 'dead-worker', now: new Date(clock), leaseMs: 60_000 });
    await db()('people_search_runs').where({ id: run.id }).update({ status: 'running' });
    const { runner } = startRunner();
    clock += 2 * 60_000;
    await runner.recoverExpired();
    expect((await taskRepository.findById(run.task_id)).status).toBe('failed');
    const failed = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(failed).toMatchObject({ status: 'failed' });
    expect(failed.error).toMatch(/Interrupted/);
    expect((await startRun(job.id)).status).toBe(202);
  });

  it('an interactive run left "running" by a crashed process is closed after it goes stale', async () => {
    const job = await makeJob();
    const old = new Date(Date.now() - INTERACTIVE_STALE_MS - 60_000).toISOString();
    const [id] = await db()('people_search_runs').insert({ job_id: job.id, trigger: 'interactive', status: 'running', created_at: old, updated_at: old });
    expect((await startRun(job.id)).status).toBe(202);
    expect((await db()('people_search_runs').where({ id }).first()).status).toBe('failed');
  });

  it('a source failure does not fail the run; a handler error is retried by the runner, then the run fails', async () => {
    const job = await makeJob();
    __setHttpTestDoubles({ fetch: async () => json({ message: 'boom' }, 500) });
    const run = (await startRun(job.id)).body.run;
    const { runUntil } = startRunner();
    await runUntil(run.task_id);
    const r1 = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(r1.status).toBe('succeeded');
    expect(['error', 'partial', 'ok']).toContain(r1.source_progress[0].status);

    // Handler-level failure (the database read for the job blows up) → retried once, then failed.
    const service = createPeopleRunService({ now: () => new Date(clock) });
    const registry = registerPeopleDiscoveryTasks(createTaskRegistry(), { service: { runTask: async () => { throw new Error('disk on fire'); } } });
    const runner = createTaskRunner({ registry, now: () => new Date(clock), random: () => 0, logger: silent, workerId: 'w' });
    const run2 = (await startRun(job.id)).body.run;
    clock = Math.max(clock, Date.now()) + 60_000;
    expect(await runner.runOnce()).toMatchObject({ outcome: 'retrying' });
    clock += 60 * 60_000;
    expect(await runner.runOnce()).toMatchObject({ outcome: 'failed' });
    expect(service).toBeTruthy();
    const r2 = (await api.get(`/api/people-runs/${run2.id}`)).body;
    expect(r2.status).toBe('failed');
    expect(r2.error).toMatch(/disk on fire/);
  });
});

describe('per-job cap: 25 discovered contacts in total', () => {
  it('a run stops linking at 25, a later run adds none, and manual links do not count', async () => {
    expect(PEOPLE_DISCOVERY_CAP).toBe(25);
    const job = await makeJob();
    const manual = await api.post('/api/contacts').send({ full_name: 'Mina Manual', company_id: job.company_id, job_id: job.id });
    expect(manual.status).toBe(201);
    __setHttpTestDoubles({ fetch: fakeNet({ pool: Array.from({ length: 30 }, (_, i) => person(i)) }) });
    const run = (await startRun(job.id)).body.run;
    const { runUntil } = startRunner();
    await runUntil(run.task_id);
    const r1 = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(r1).toMatchObject({ status: 'succeeded', contacts_linked: 25, contacts_created: 25, skipped_cap: 5, cap_reached: true });
    expect(r1.source_progress[0].notes.join(' ')).toMatch(/5 person\(s\) not added: this job already has 25 discovered contacts/);
    expect(await discoveryLinks(job.id)).toBe(25);
    // People beyond the cap were not created at all (no hidden contacts).
    expect(Number((await db()('contacts').count({ n: '*' }).first()).n)).toBe(26);
    expect((await api.get(`/api/jobs/${job.id}/contacts`)).body.linked).toHaveLength(26);

    // Second run with new people: still capped in total — not 25 more.
    __setHttpTestDoubles({ fetch: fakeNet({ pool: Array.from({ length: 10 }, (_, i) => person(40 + i)) }) });
    const run2 = (await startRun(job.id)).body.run;
    await runUntil(run2.task_id);
    expect((await api.get(`/api/people-runs/${run2.id}`)).body).toMatchObject({ contacts_linked: 0, skipped_cap: 10, cap_reached: true });
    expect(await discoveryLinks(job.id)).toBe(25);

    // Unlinking one discovered contact frees exactly one place.
    const some = await db()('job_contacts').where({ job_id: job.id, link_source: 'discovery' }).first();
    expect((await api.delete(`/api/jobs/${job.id}/contacts/${some.contact_id}`)).status).toBe(204);
    __setHttpTestDoubles({ fetch: fakeNet({ pool: Array.from({ length: 10 }, (_, i) => person(40 + i)) }) });
    const run3 = (await startRun(job.id)).body.run;
    await runUntil(run3.task_id);
    expect((await api.get(`/api/people-runs/${run3.id}`)).body).toMatchObject({ contacts_linked: 1 });
    expect(await discoveryLinks(job.id)).toBe(25);
  });

  it('the cap is per job, and the compatibility endpoint obeys it too', async () => {
    const job = await makeJob();
    __setHttpTestDoubles({ fetch: fakeNet({ pool: Array.from({ length: 30 }, (_, i) => person(i)) }) });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(res.status).toBe(200);
    expect(res.body.cap).toEqual({ limit: 25, discovery_links: 25, reached: true });
    expect(res.body.contacts.linked).toHaveLength(25);

    // Another job at the same company: the existing contacts can be linked there (its own cap).
    const other = await makeJob({ title: 'Platform Engineer', job_url: 'https://acme.com/jobs/3' });
    __setHttpTestDoubles({ fetch: fakeNet({ pool: Array.from({ length: 30 }, (_, i) => person(i)) }) });
    const run = (await startRun(other.id)).body.run;
    const { runUntil } = startRunner();
    await runUntil(run.task_id);
    expect(await discoveryLinks(other.id)).toBe(25);
  });
});

describe('rejected and "Delete and forget" people', () => {
  it('a rejected contact is skipped: not changed, not re-linked to another job, and stays rejected', async () => {
    const p = person(0);
    __setHttpTestDoubles({ fetch: fakeNet({ pool: [p, person(1)] }) });
    const job = await makeJob();
    await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    const rejected = await db()('contacts').where({ full_name: p.name }).first();
    expect((await api.patch(`/api/contacts/${rejected.id}`).send({ review_status: 'rejected' })).status).toBe(200);
    const sourcesBefore = await db()('contact_sources').where({ contact_id: rejected.id });
    const obsBefore = await db()('contact_observations').where({ contact_id: rejected.id });

    // New evidence about the rejected person (a different title), in a background run for another job.
    const other = await makeJob({ title: 'Platform Engineer', job_url: 'https://acme.com/jobs/3' });
    __setHttpTestDoubles({ fetch: fakeNet({ pool: [p, person(1)], designation: (x) => (x === p ? 'Staff Engineer' : 'Senior Software Engineer') }) });
    const run = (await startRun(other.id)).body.run;
    const { runUntil } = startRunner();
    await runUntil(run.task_id);
    const done = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(done).toMatchObject({ status: 'succeeded', skipped_rejected: 1, contacts_linked: 1 });
    expect(done.source_progress[0].notes.join(' ')).toMatch(/1 person\(s\) you rejected were skipped/);
    const after = await db()('contacts').where({ id: rejected.id }).first();
    expect(after).toMatchObject({ review_status: 'rejected', designation: rejected.designation });
    expect(await db()('contact_sources').where({ contact_id: rejected.id })).toEqual(sourcesBefore);
    expect(await db()('contact_observations').where({ contact_id: rejected.id })).toEqual(obsBefore);
    expect(await db()('job_contacts').where({ job_id: other.id, contact_id: rejected.id })).toEqual([]);
    // Rejection is preserved on the original job (D9): still linked there, still rejected.
    expect(await db()('job_contacts').where({ job_id: job.id, contact_id: rejected.id })).toHaveLength(1);
  });

  it('a person deleted with "Delete and forget" is not re-created by a background run', async () => {
    const p = person(0);
    __setHttpTestDoubles({ fetch: fakeNet({ pool: [p] }) });
    const job = await makeJob();
    await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    const c = await db()('contacts').where({ full_name: p.name }).first();
    expect((await api.delete(`/api/contacts/${c.id}?forget=true`)).status).toBe(204);
    __setHttpTestDoubles({ fetch: fakeNet({ pool: [p] }) });
    const run = (await startRun(job.id)).body.run;
    const { runUntil } = startRunner();
    await runUntil(run.task_id);
    expect((await api.get(`/api/people-runs/${run.id}`)).body).toMatchObject({ skipped_suppressed: 1, contacts_created: 0, contacts_linked: 0 });
    expect(await db()('contacts').where({ full_name: p.name })).toEqual([]);
    // The background run never lifts a suppression.
    expect(await db()('contact_suppressions')).not.toEqual([]);
    expect(await db()('audit_log').where({ action: 'suppression_lifted' })).toEqual([]);
  });
});

describe('no AI, Hunter or Tomba in background discovery', () => {
  it('even with AI configured and consent given, the background task makes no AI or email-finder call', async () => {
    await api.patch('/api/settings').send({ ai_contact_consent: true });
    const ai = getAiProvider();
    ai.configured = true;
    const callsBefore = ai.calls.length;
    const html = `<html><body><h1>Senior Backend Engineer</h1><p>Contact Priya Sharma, Engineering Manager, for questions. Our team page lists everyone.</p></body></html>`;
    const net = fakeNet({ pool: [person(0)] });
    const fetch = async (url, opts) => (url === 'https://acme.com/jobs/1' || /acme\.com\/(team|about|people|blog)/.test(url) ? new Response(html, { headers: { 'content-type': 'text/html' } }) : net(url, opts));
    __setHttpTestDoubles({ fetch });
    const job = await makeJob();
    const run = (await startRun(job.id, { sources: ['job_posting', 'linkedin_search', 'team_page', 'blog', 'github', 'web_search', 'email_search'] })).body.run;
    const { runUntil } = startRunner();
    await runUntil(run.task_id);
    const done = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(done.status).toBe('succeeded');
    expect(ai.calls.length).toBe(callsBefore);
    expect(net.calls.urls.filter((u) => /hunter\.io|tomba\.io/.test(u))).toEqual([]);
    const web = done.source_progress.find((s) => s.source === 'web_search');
    expect(web.notes.join(' ')).toMatch(/not used in background discovery/);
    // Nothing was sent: no Gmail/outreach rows.
    for (const t of ['outreach_messages', 'email_events']) if (await db().schema.hasTable(t)) expect(await db()(t)).toEqual([]);
  });

  it('the compatibility endpoint still uses AI name reading with consent (unchanged behaviour)', async () => {
    await api.patch('/api/settings').send({ ai_contact_consent: true });
    const ai = getAiProvider();
    ai.configured = true;
    const text = 'Join the payments team led by Priya Sharma, Engineering Manager. You will work with Ravi Kumar, Senior Software Engineer.';
    ai.enqueue({ people: [{ full_name: 'Priya Sharma', designation: 'Engineering Manager' }, { full_name: 'Ravi Kumar', designation: 'Senior Software Engineer' }] });
    const job = await makeJob({ description: text });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['job_posting'] });
    expect(res.status).toBe(200);
    expect(res.body.contacts.linked.map((c) => c.full_name).sort()).toEqual(['Priya Sharma', 'Ravi Kumar']);
  });
});

describe('security', () => {
  it('needs the CSRF header and sign-in; reading and cancelling runs need sign-in too', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    const job = await makeJob();
    expect((await request(app).post(`/api/jobs/${job.id}/people/runs`).set('Origin', LOCAL).send({})).status).toBe(403);
    expect((await request(app).post(`/api/jobs/${job.id}/people/runs`).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({})).status).toBe(401);
    expect((await request(app).get(`/api/jobs/${job.id}/people/runs`)).status).toBe(401);
    expect((await request(app).get('/api/people-runs/1')).status).toBe(401);
    expect((await request(app).post('/api/people-runs/1/cancel').set('X-Requested-With', 'job-agent').set('Origin', LOCAL)).status).toBe(401);
    expect(await db()('people_search_runs')).toEqual([]);
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    const ok = await s.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['linkedin_search'] });
    expect(ok.status).toBe(202);
    // Signed in but without the CSRF token: refused.
    const noToken = await request(app).post(`/api/people-runs/${ok.body.run.id}/cancel`).set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('Origin', LOCAL);
    expect(noToken.status).toBe(403);
    expect((await s.get(`/api/people-runs/${ok.body.run.id}`)).status).toBe(200);
  });

  it('starting runs is rate limited (shared with the job-discovery run limit); reading progress is not', async () => {
    const app = createApp({ discoveryRunLimit: { perMinute: 2, perHour: 100 } });
    const c = { post: (u) => request(app).post(u).set('X-Requested-With', 'job-agent'), get: (u) => request(app).get(u) };
    const jobs = [];
    for (let i = 0; i < 3; i++) jobs.push(await makeJob({ title: `Engineer ${i}`, job_url: `https://acme.com/jobs/r${i}` }));
    expect((await c.post(`/api/jobs/${jobs[0].id}/people/runs`).send({})).status).toBe(202);
    expect((await c.post(`/api/jobs/${jobs[1].id}/people/runs`).send({})).status).toBe(202);
    const over = await c.post(`/api/jobs/${jobs[2].id}/people/runs`).send({});
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('RATE_LIMITED');
    for (let i = 0; i < 5; i++) expect((await c.get(`/api/jobs/${jobs[0].id}/people/runs`)).status).toBe(200);
    expect(await db()('people_search_runs').where({ job_id: jobs[2].id })).toEqual([]);
  });
});

describe('import graph', () => {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const walk = (roots) => {
    const seen = new Map();
    const queue = roots.map((r) => [path.join(SRC, r), null]);
    while (queue.length) {
      const [file, parent] = queue.shift();
      if (seen.has(file)) continue;
      seen.set(file, parent);
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
        const target = path.resolve(path.dirname(file), m[1] || m[2]);
        if (fs.existsSync(target)) queue.push([target, file]);
      }
    }
    const chain = (f) => {
      const out = [];
      for (let c = f; c; c = seen.get(c)) out.unshift(path.relative(SRC, c));
      return out.join(' → ');
    };
    return { seen, chain };
  };

  it('the discover_people task cannot reach Gmail, outreach, campaigns, follow-ups, AI or email finders', () => {
    const { seen, chain } = walk(['tasks/handlers/peopleDiscovery.js']);
    expect(seen.size).toBeGreaterThan(15); // the walk really followed imports (sources, contacts, repositories)
    expect([...seen.keys()].some((f) => f.endsWith(path.join('discovery', 'runCore.js')))).toBe(true);
    const forbidden = [...seen.keys()].filter((f) =>
      /services[\\/](gmail|outreach|followups|campaigns)[\\/]|integrations[\\/](google\.js$|emailProviders[\\/])|[\\/]ai[\\/]|discovery[\\/](aiPeople|discoveryService)\.js$|routes[\\/]/.test(f)
    );
    expect(forbidden.map(chain)).toEqual([]);
  });
});
