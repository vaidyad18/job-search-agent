/**
 * M6 regressions found by replaying real public board data through the app.
 *  1. Greenhouse boards hosted on a company careers page (absolute_url = https://stripe.com/jobs/search?gh_jid=123)
 *     collapsed into ONE job: the canonical URL dropped the whole query, so every posting looked like a duplicate.
 *  2. "A job, internship, substantial project … counts" made a full-time posting an internship.
 */
import { describe, it, expect } from 'vitest';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { normalizeUrl, normalizeJobUrl } from '../src/utils/normalize.js';
import { detectEmploymentType } from '../src/services/jobs/facts.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { createJobDiscoveryService } from '../src/services/jobDiscovery/jobDiscoveryService.js';

describe('canonical job URLs keep job-identifying parameters', () => {
  it('keeps gh_jid / ashby_jid / jobId-style parameters and drops tracking ones', () => {
    expect(normalizeJobUrl('https://www.stripe.com/jobs/search?gh_jid=8138044&utm_source=x')).toBe('stripe.com/jobs/search?gh_jid=8138044');
    expect(normalizeJobUrl('https://acme.com/careers?utm_medium=a&gh_src=abc')).toBe('acme.com/careers');
    expect(normalizeJobUrl('https://acme.com/careers/?ashby_jid=abc-1&jobId=7')).toBe('acme.com/careers?ashby_jid=abc-1&jobid=7');
    expect(normalizeJobUrl('https://acme.com/careers?jobId=7')).toBe(normalizeJobUrl('https://acme.com/careers?utm_campaign=z&JOBID=7'));
    expect(normalizeJobUrl('https://acme.com/careers?gh_jid=')).toBe('acme.com/careers');
    expect(normalizeJobUrl('not a url')).toBeNull();
    // normalizeUrl itself is unchanged (companies, LinkedIn profiles and other callers still use it).
    expect(normalizeUrl('https://stripe.com/jobs/search?gh_jid=1')).toBe('stripe.com/jobs/search');
  });

  it('manual adds: different gh_jid values are different jobs; the same one with tracking parameters is a duplicate', async () => {
    const add = (job_url, title) => api.post('/api/job-feed').send({ title, company: { name: 'Stripe' }, job_url });
    expect((await add('https://stripe.com/jobs/search?gh_jid=1', 'Backend Engineer')).status).toBe(201);
    expect((await add('https://stripe.com/jobs/search?gh_jid=2', 'Frontend Engineer')).status).toBe(201);
    const dup = await add('https://stripe.com/jobs/search?utm_source=li&gh_jid=2', 'Frontend Engineer');
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_JOB');
  });

  it('jobs saved before the change (query-less key) are still found as duplicates of the same job, and only of it', async () => {
    const { body: old } = await api.post('/api/job-feed').send({ title: 'Data Engineer', company: { name: 'Stripe' }, job_url: 'https://stripe.com/jobs/search?gh_jid=77' });
    await getDb()('jobs').where({ id: old.id }).update({ job_url_normalized: 'stripe.com/jobs/search' }); // the pre-M6 stored form
    const same = await api.post('/api/job-feed').send({ title: 'Data Engineer', company: { name: 'Stripe' }, job_url: 'https://stripe.com/jobs/search?gh_jid=77&utm_source=x' });
    expect(same.status).toBe(409);
    expect(same.body.error.details.job_id).toBe(old.id);
    const other = await api.post('/api/job-feed').send({ title: 'ML Engineer', company: { name: 'Stripe' }, job_url: 'https://stripe.com/jobs/search?gh_jid=78' });
    expect(other.status).toBe(201);
  });

  it('discovery stores every posting of a careers-page Greenhouse board as its own job, and re-runs are idempotent', async () => {
    const jobs = [1, 2, 3].map((n) => ({
      id: 900 + n,
      internal_job_id: 50,
      title: `Backend Engineer ${n}`,
      updated_at: '2026-12-01T10:00:00-05:00',
      location: { name: 'Remote' },
      absolute_url: `https://stripe.com/jobs/search?gh_jid=${900 + n}`,
      content: '&lt;p&gt;Build APIs with Go.&lt;/p&gt;',
      metadata: null,
    }));
    __setHttpTestDoubles({
      resolve: async () => ['93.184.216.34'],
      fetch: async (url) =>
        String(url).startsWith('https://boards-api.greenhouse.io/v1/boards/stripe/jobs')
          ? new Response(JSON.stringify({ jobs, meta: { total: 3 } }), { headers: { 'content-type': 'application/json' } })
          : new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }),
    });
    const { body: source } = await api.post('/api/job-discovery/sources').send({ company_name: 'Stripe', platform: 'greenhouse', board: 'stripe' });
    const service = createJobDiscoveryService({ pauseMs: 0 });
    const first = await service.runSource(source.id, { trigger: 'manual' });
    expect(first).toMatchObject({ status: 'succeeded', jobs_new: 3 });
    const urls = (await getDb()('jobs').select('job_url', 'job_url_normalized')).map((r) => r.job_url_normalized).sort();
    expect(urls).toEqual(['stripe.com/jobs/search?gh_jid=901', 'stripe.com/jobs/search?gh_jid=902', 'stripe.com/jobs/search?gh_jid=903']);
    const again = await service.runSource(source.id, { trigger: 'manual' });
    expect(again).toMatchObject({ status: 'succeeded', jobs_new: 0, jobs_unchanged: 3 });
    expect((await getDb()('jobs').count({ n: '*' }).first()).n).toBe(3);
  });
});

describe('employment type from description text', () => {
  it('does not call a role an internship because the word appears', () => {
    expect(detectEmploymentType('Experience building backend software. A job, internship, substantial project, or similar experience counts. How GitLab Supports Full-Time Employees')).toBe('full_time');
    expect(detectEmploymentType('Many of our engineers started as interns. Former internship alumni welcome.')).toBeNull();
  });

  it('still recognizes postings that are internships', () => {
    for (const t of ['This is a 6-month internship based in Pune.', 'Summer Internship 2027 – Software', 'Stipend: ₹30,000 per month', 'We are hiring backend interns!', 'Internship duration: 3 months', 'This role is a paid internship.', 'Employment type: Intern', 'Join us as an engineering intern']) {
      expect(detectEmploymentType(t), t).toBe('internship');
    }
    expect(detectEmploymentType('This is a full-time role.')).toBe('full_time');
    expect(detectEmploymentType('Contract position, 6 months')).toBe('contract');
  });
});
