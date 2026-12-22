import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { createApp } from '../src/app.js';
import { getDb } from '../src/db/connection.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { jobFeedService } from '../src/services/jobs/jobFeedService.js';

const LOCAL = 'http://localhost:5173';
const add = (over = {}) => api.post('/api/job-feed').send({ title: 'Backend Engineer', company: { name: 'Acme' }, ...over });
const feed = (q = '') => api.get(`/api/job-feed${q}`);
const setCreated = (id, at) => getDb()('jobs').where({ id }).update({ created_at: at });

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: async () => new Response('not found', { status: 404 }) });
});

describe('adding jobs to the feed', () => {
  it('creates an untracked inbox job with exactly the details given (nothing invented)', async () => {
    const res = await add({ job_url: 'https://jobs.lever.co/acme/123', location: 'Pune, India', workplace_type: 'hybrid', employment_type: 'full_time', experience_text: '3-5 years', description: 'Build payment APIs in Go.' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Backend Engineer', company_name: 'Acme', feed_status: 'new', application_id: null, location: 'Pune, India', workplace_type: 'hybrid', employment_type: 'full_time', experience_text: '3-5 years' });
    expect(res.body.created_at).toBeTruthy(); // date discovered
    const bare = await add({ title: 'Data Engineer', company: { name: 'Initech' } });
    expect(bare.body).toMatchObject({ location: null, workplace_type: null, employment_type: null, experience_text: null, description: null, job_url: null });
    expect(await getDb()('applications').count({ n: '*' }).first()).toEqual({ n: 0 });
  });

  it('validates input with field errors', async () => {
    const res = await api.post('/api/job-feed').send({ title: '', company: { name: '' }, job_url: 'ftp://x', workplace_type: 'moon' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['title', 'company.name', 'job_url', 'workplace_type']));
  });

  it('refuses duplicates by normalized URL, and says whether the existing job is dismissed or tracked', async () => {
    const first = await add({ job_url: 'https://jobs.lever.co/acme/123?utm_source=linkedin' });
    const dup = await add({ title: 'Other title', job_url: 'https://JOBS.lever.co/acme/123/' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'DUPLICATE_JOB', details: { job_id: first.body.id, feed_status: 'new', tracked: false } });
    await api.post(`/api/job-feed/${first.body.id}/dismiss`);
    expect((await add({ job_url: 'https://jobs.lever.co/acme/123' })).body.error.details.feed_status).toBe('dismissed'); // stays dismissed
    // A job saved through the existing "Add job" flow is a duplicate too, and is reported as tracked.
    const tracked = await api.post('/api/jobs').send({ title: 'SRE', company: { name: 'Acme' }, job_url: 'https://boards.greenhouse.io/acme/jobs/9' });
    expect((await add({ job_url: 'https://boards.greenhouse.io/acme/jobs/9' })).body.error.details).toMatchObject({ job_id: tracked.body.id, tracked: true });
    expect(await getDb()('jobs').count({ n: '*' }).first()).toEqual({ n: 2 });
  });

  it('URL extraction failure: the existing extractor reports it (with partial details) and manual entry still saves to the feed', async () => {
    const page = '<html><head><title>Platform Engineer | Initech Careers</title></head><body><div id="root"></div></body></html>';
    __setHttpTestDoubles({ fetch: async (url) => (url.endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response(page, { status: 200, headers: { 'content-type': 'text/html' } })) });
    const ex = await api.post('/api/jobs/extract').send({ url: 'https://careers.initech.example/jobs/9' });
    expect(ex.status).toBe(422);
    expect(ex.body.error.details.partial.job_url).toBe('https://careers.initech.example/jobs/9');
    const manual = await add({ title: 'Platform Engineer', company: { name: 'Initech' }, job_url: 'https://careers.initech.example/jobs/9' });
    expect(manual.status).toBe(201);
    expect(manual.body).toMatchObject({ feed_status: 'new', job_url: 'https://careers.initech.example/jobs/9', description: null });
  });

  it('manual correction uses the existing PATCH /api/jobs/:id, with the same duplicate check', async () => {
    const a = await add({ job_url: 'https://jobs.lever.co/acme/1' });
    const b = await add({ title: 'Other', job_url: 'https://jobs.lever.co/acme/2' });
    const fixed = await api.patch(`/api/jobs/${a.body.id}`).send({ title: 'Senior Backend Engineer', workplace_type: 'remote' });
    expect(fixed.body).toMatchObject({ title: 'Senior Backend Engineer', workplace_type: 'remote', feed_status: 'new' });
    expect((await api.patch(`/api/jobs/${b.body.id}`).send({ job_url: 'https://jobs.lever.co/acme/1' })).status).toBe(409);
  });
});

describe('listing: search, filters, sorting and pagination', () => {
  let ids;
  beforeEach(async () => {
    const mk = async (over, created) => {
      const { body } = await add(over);
      await setCreated(body.id, created);
      return body.id;
    };
    ids = {
      go: await mk({ title: 'Backend Engineer', company: { name: 'Acme Payments' }, location: 'Pune, India', workplace_type: 'hybrid', employment_type: 'full_time', description: 'We use Go and PostgreSQL.' }, '2026-12-18 09:00:00'),
      react: await mk({ title: 'Frontend Engineer', company: { name: 'Globex' }, location: 'Remote (India)', workplace_type: 'remote', employment_type: 'contract', description: 'React and TypeScript.' }, '2026-12-10 09:00:00'),
      intern: await mk({ title: 'Data Intern', company: { name: 'Initech' }, location: 'Bengaluru', workplace_type: 'onsite', employment_type: 'internship' }, '2026-11-01 09:00:00'),
    };
  });

  it('lists newest first with a description preview, counts and paging info', async () => {
    const res = await feed();
    expect(res.status).toBe(200);
    expect(res.body.items.map((j) => j.id)).toEqual([ids.go, ids.react, ids.intern]);
    expect(res.body).toMatchObject({ total: 3, page: 1, page_size: 20, pages: 1, counts: { new: 3, saved: 0, dismissed: 0 } });
    const go = res.body.items[0];
    expect(go).toMatchObject({ company_name: 'Acme Payments', description_preview: 'We use Go and PostgreSQL.', tracked: false, feed_status: 'new' });
    expect(go.description).toBeUndefined(); // the list never sends full descriptions
    expect((await feed('?sort=oldest')).body.items.map((j) => j.id)).toEqual([ids.intern, ids.react, ids.go]);
  });

  it('long descriptions are cut to a whitespace-collapsed preview', async () => {
    const { body } = await add({ title: 'Writer', company: { name: 'Words Co' }, description: `Line one.\n\n${'word '.repeat(200)}` });
    const item = (await feed('?search=Writer')).body.items[0];
    expect(item.id).toBe(body.id);
    expect(item.description_preview.length).toBeLessThanOrEqual(321);
    expect(item.description_preview).toMatch(/^Line one\. word word/);
    expect(item.description_preview.endsWith('…')).toBe(true);
  });

  it('searches title, company and description keywords; every term must match; wildcards are literal', async () => {
    const hits = async (q) => (await feed(`?search=${encodeURIComponent(q)}`)).body.items.map((j) => j.id);
    expect(await hits('frontend')).toEqual([ids.react]); // title, case-insensitive
    expect(await hits('acme')).toEqual([ids.go]); // company
    expect(await hits('postgresql')).toEqual([ids.go]); // description keyword
    expect(await hits('engineer react')).toEqual([ids.react]); // all terms
    expect(await hits('engineer cobol')).toEqual([]);
    expect(await hits('%')).toEqual([]);
    expect(await hits('_')).toEqual([]);
  });

  it('filters by location, work mode, employment type and date discovered', async () => {
    const hits = async (q) => (await feed(q)).body.items.map((j) => j.id);
    expect(await hits('?location=india')).toEqual([ids.go, ids.react]);
    expect(await hits('?workplace_type=remote')).toEqual([ids.react]);
    expect(await hits('?employment_type=internship')).toEqual([ids.intern]);
    expect(await hits('?workplace_type=hybrid&location=pune&employment_type=full_time')).toEqual([ids.go]);
    const now = new Date('2026-12-19T09:00:00Z');
    const within = async (d) => (await jobFeedService.list({ since_days: d }, { now })).items.map((j) => j.id);
    expect(await within(3)).toEqual([ids.go]);
    expect(await within(14)).toEqual([ids.go, ids.react]);
    expect(await within(90)).toEqual([ids.go, ids.react, ids.intern]);
  });

  it('paginates with stable ordering and reports totals', async () => {
    for (let i = 0; i < 4; i++) await add({ title: `Role ${i}`, company: { name: 'Paging Co' } });
    const p1 = await feed('?search=Role&page_size=3');
    const p2 = await feed('?search=Role&page_size=3&page=2');
    expect(p1.body).toMatchObject({ total: 4, pages: 2, page: 1 });
    expect(p1.body.items).toHaveLength(3);
    expect(p2.body.items).toHaveLength(1);
    expect(new Set([...p1.body.items, ...p2.body.items].map((j) => j.id)).size).toBe(4);
    expect((await feed('?search=Role&page_size=3&page=9')).body.items).toEqual([]);
  });

  it('rejects invalid query parameters', async () => {
    for (const q of ['?page=0', '?page_size=500', '?sort=random', '?workplace_type=moon', '?since_days=2', '?view=archived']) {
      const res = await feed(q);
      expect(res.status, q).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('save, unsave, dismiss, restore and track', () => {
  it('saves and unsaves; views and counts follow', async () => {
    const { body: job } = await add();
    const saved = await api.post(`/api/job-feed/${job.id}/save`);
    expect(saved.body.feed_status).toBe('saved');
    expect((await api.post(`/api/job-feed/${job.id}/save`)).body.feed_status).toBe('saved'); // idempotent
    expect((await feed('?view=saved')).body.items.map((j) => j.id)).toEqual([job.id]);
    expect((await feed('?view=new')).body.items).toEqual([]);
    expect((await feed()).body.counts).toEqual({ new: 0, saved: 1, dismissed: 0 });
    expect((await api.post(`/api/job-feed/${job.id}/unsave`)).body.feed_status).toBe('new');
    expect((await feed('?view=saved')).body.items).toEqual([]);
  });

  it('dismissed jobs leave the default view and come back with restore', async () => {
    const { body: job } = await add();
    expect((await api.post(`/api/job-feed/${job.id}/dismiss`)).body.feed_status).toBe('dismissed');
    expect((await feed()).body.items).toEqual([]);
    expect((await feed('?view=dismissed')).body.items.map((j) => j.id)).toEqual([job.id]);
    expect((await feed('?view=all')).body.total).toBe(1);
    expect((await api.post(`/api/job-feed/${job.id}/restore`)).body.feed_status).toBe('new');
    expect((await feed()).body.items.map((j) => j.id)).toEqual([job.id]);
  });

  it('track moves a job into the existing application workflow (idempotent); tracked jobs cannot be unsaved or dismissed', async () => {
    const { body: job } = await add();
    const tracked = await api.post(`/api/job-feed/${job.id}/track`);
    expect(tracked.body).toMatchObject({ feed_status: 'saved', application_status: 'saved' });
    expect((await api.post(`/api/job-feed/${job.id}/track`)).body.application_id).toBe(tracked.body.application_id);
    expect(await getDb()('applications').where({ job_id: job.id }).count({ n: '*' }).first()).toEqual({ n: 1 });
    expect((await api.get(`/api/jobs/${job.id}/application`)).body.status).toBe('saved');
    for (const action of ['unsave', 'dismiss']) {
      const res = await api.post(`/api/job-feed/${job.id}/${action}`);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('JOB_TRACKED');
    }
    expect((await feed()).body.items[0]).toMatchObject({ tracked: true, application_status: 'saved' });
  });

  it('a dismissed job can still be tracked directly', async () => {
    const { body: job } = await add();
    await api.post(`/api/job-feed/${job.id}/dismiss`);
    expect((await api.post(`/api/job-feed/${job.id}/track`)).body).toMatchObject({ feed_status: 'saved', application_status: 'saved' });
  });

  it('unknown ids are 404 and bad ids are 400', async () => {
    expect((await api.post('/api/job-feed/9999/save')).status).toBe(404);
    expect((await api.post('/api/job-feed/abc/save')).status).toBe(400);
  });

  it('deleting an untracked feed job uses the existing DELETE /api/jobs/:id', async () => {
    const { body: job } = await add();
    expect((await api.delete(`/api/jobs/${job.id}`)).status).toBe(204);
    expect((await feed('?view=all')).body.total).toBe(0);
  });
});

describe('existing flows are unchanged', () => {
  it('"Add job" (POST /api/jobs) still creates a tracked, saved job; the dashboard lists tracked jobs, not feed entries', async () => {
    const tracked = await api.post('/api/jobs').send({ title: 'SRE', company: { name: 'Acme' } });
    expect(tracked.body).toMatchObject({ feed_status: 'saved', application_status: 'saved' });
    const inbox = await add({ title: 'Inbox only', company: { name: 'Globex' } });
    const dismissed = await add({ title: 'Dismissed', company: { name: 'Globex' } });
    await api.post(`/api/job-feed/${dismissed.body.id}/dismiss`);
    expect((await api.get('/api/dashboard/jobs')).body.map((j) => j.id)).toEqual([tracked.body.id]);
    expect((await api.get('/api/dashboard/summary')).body.stats.jobs).toBe(1);
    expect((await api.get('/api/jobs?tracked=true')).body.map((j) => j.id)).toEqual([tracked.body.id]);
    expect((await api.get('/api/jobs')).body).toHaveLength(3); // unchanged default: every job
    // tracking a feed job brings it into the dashboard
    await api.post(`/api/job-feed/${inbox.body.id}/track`);
    expect((await api.get('/api/dashboard/jobs')).body.map((j) => j.id).sort()).toEqual([tracked.body.id, inbox.body.id].sort());
  });

  it('the dashboard still lists an untracked job that has outreach, so no outreach is hidden', async () => {
    const { body: job } = await add({ title: 'Has outreach' });
    const [contactId] = await getDb()('contacts').insert({ company_id: job.company_id, full_name: 'Asha Iyer', normalized_name: 'asha iyer' });
    await getDb()('outreach').insert({ job_id: job.id, contact_id: contactId, channel: 'email', message_type: 'cold_email', status: 'draft' });
    expect((await api.get('/api/dashboard/jobs')).body.map((j) => j.id)).toEqual([job.id]);
  });
});

describe('authentication and CSRF', () => {
  it('requires the CSRF header for writes', async () => {
    const res = await api.raw().post('/api/job-feed').send({ title: 'x', company: { name: 'y' } });
    expect(res.body.error.code).toBe('CSRF_REJECTED');
    expect((await api.raw().post('/api/job-feed/1/save')).body.error.code).toBe('CSRF_REJECTED');
  });

  it('requires sign-in when a password is set, and works once signed in', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    expect((await request(app).get('/api/job-feed')).status).toBe(401);
    expect((await request(app).post('/api/job-feed/1/dismiss').set('X-Requested-With', 'job-agent').set('Origin', LOCAL)).status).toBe(401);
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    const created = await s.post('/api/job-feed').send({ title: 'Backend Engineer', company: { name: 'Acme' } });
    expect(created.status).toBe(201);
    expect((await s.get('/api/job-feed')).body.total).toBe(1);
    expect((await s.post(`/api/job-feed/${created.body.id}/save`)).body.feed_status).toBe('saved');
    // the session's CSRF token is required for writes
    expect((await request(app).post(`/api/job-feed/${created.body.id}/dismiss`).set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('Origin', LOCAL)).status).toBe(403);
  });
});

describe('migration', () => {
  it('existing jobs become "saved" (they are already tracked) and rollback removes only the new column', async () => {
    const db = getDb();
    await db.migrate.down(); // undo only the latest migration (job feed)
    const [companyId] = await db('companies').insert({ name: 'Old Co', normalized_name: 'old co' });
    const [jobId] = await db('jobs').insert({ company_id: companyId, title: 'Old job' });
    await db.migrate.latest();
    expect(await db('jobs').where({ id: jobId }).first()).toMatchObject({ title: 'Old job', feed_status: 'saved' });
    const indexes = (await db.raw("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'jobs'")).map((r) => r.name);
    expect(indexes).toEqual(expect.arrayContaining(['jobs_feed_status_created_at_index', 'jobs_created_at_index', 'jobs_workplace_type_index', 'jobs_employment_type_index']));
  });
});
