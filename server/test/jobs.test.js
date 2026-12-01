import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { getAiProvider } from '../src/ai/index.js';
import { extractJsonLdJob } from '../src/services/jobs/jsonld.js';
import { detectSkills, detectExperience } from '../src/services/jobs/keywords.js';

const JD = `We are hiring a Backend Engineer to build APIs.
Requirements:
- 2-4 years of experience with Node.js and PostgreSQL
- Experience with AWS and Docker
Nice to have: Kubernetes, GraphQL`;

/** Fake fetch: routes map URL → { status, body, type }. Robots.txt defaults to 404 (allowed). */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const r = routes[url] ?? (url.endsWith('/robots.txt') ? { status: 404, body: '' } : { status: 404, body: 'not found' });
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status ?? 200, headers: { 'content-type': r.type ?? (typeof r.body === 'string' ? 'text/html' : 'application/json') } });
  };
  fn.calls = calls;
  return fn;
}

const aiJob = (over = {}) => ({
  title: 'Backend Engineer',
  company_name: null,
  location: null,
  employment_type: 'full_time',
  workplace_type: null,
  experience_text: '2-4 years',
  experience_min: 2,
  experience_max: 4,
  required_skills: ['Node.js', 'PostgreSQL', 'AWS', 'Docker', 'Haskell'], // Haskell is not in the text → must be dropped
  nice_to_have_skills: ['Kubernetes', 'GraphQL'],
  ...over,
});

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeFetch({}) });
  getAiProvider().configured = true;
});

describe('job extraction pipeline', () => {
  it('extracts from Greenhouse public API', async () => {
    const f = fakeFetch({
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?content=true': {
        body: { id: 123, title: 'Backend Engineer', location: { name: 'Bengaluru' }, content: '&lt;p&gt;' + JD.replace(/\n/g, '&lt;br&gt;') + '&lt;/p&gt;', absolute_url: 'https://boards.greenhouse.io/acme/jobs/123', departments: [{ name: 'Engineering' }] },
      },
      'https://boards-api.greenhouse.io/v1/boards/acme': { body: { name: 'Acme Inc' } },
    });
    __setHttpTestDoubles({ fetch: f });
    getAiProvider().enqueue(aiJob());
    const res = await api.post('/api/jobs/extract').send({ url: 'https://boards.greenhouse.io/acme/jobs/123' });
    expect(res.status).toBe(200);
    const d = res.body.draft;
    expect(d.source_type).toBe('greenhouse');
    expect(d.company.name).toBe('Acme Inc');
    expect(d.location).toBe('Bengaluru');
    expect(d.department).toBe('Engineering');
    expect(d.description).toContain('Node.js and PostgreSQL');
    expect(d.required_skills).toContain('PostgreSQL');
    expect(d.required_skills).not.toContain('Haskell');
    expect(d.experience_min).toBe(2);
  });

  it('extracts from Lever and flags slug-guessed company name', async () => {
    const id = '0f3e1a2b-1111-2222-3333-444455556666';
    __setHttpTestDoubles({
      fetch: fakeFetch({
        [`https://api.lever.co/v0/postings/acme-labs/${id}`]: {
          body: { id, text: 'Frontend Engineer', categories: { location: 'Remote', commitment: 'Full-time', team: 'Web' }, descriptionPlain: JD, lists: [], hostedUrl: `https://jobs.lever.co/acme-labs/${id}`, applyUrl: `https://jobs.lever.co/acme-labs/${id}/apply` },
        },
      }),
    });
    getAiProvider().enqueue(aiJob({ title: 'Frontend Engineer' }));
    const res = await api.post('/api/jobs/extract').send({ url: `https://jobs.lever.co/acme-labs/${id}` });
    expect(res.status).toBe(200);
    expect(res.body.draft.company.name).toBe('Acme Labs');
    expect(res.body.draft.employment_type).toBe('full_time');
    expect(res.body.warnings.join(' ')).toMatch(/guessed from the URL/);
  });

  it('falls back to JSON-LD on a company careers page', async () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [{ '@type': 'Organization', name: 'x' }, { '@type': 'JobPosting', title: 'Data Engineer', description: `<p>${JD}</p>`, hiringOrganization: { '@type': 'Organization', name: 'Globex', sameAs: 'https://globex.com' }, jobLocation: { address: { addressLocality: 'Pune', addressCountry: 'IN' } }, employmentType: 'FULL_TIME' }],
    })}</script></head><body><h1>Data Engineer</h1></body></html>`;
    __setHttpTestDoubles({ fetch: fakeFetch({ 'https://globex.com/careers/data-engineer': { body: html } }) });
    getAiProvider().enqueue(aiJob({ title: 'Data Engineer' }));
    const res = await api.post('/api/jobs/extract').send({ url: 'https://globex.com/careers/data-engineer' });
    expect(res.status).toBe(200);
    expect(res.body.draft.source_type).toBe('jsonld');
    expect(res.body.draft.company).toEqual({ name: 'Globex', website: 'https://globex.com' });
    expect(res.body.draft.location).toBe('Pune, IN');
  });

  it('respects robots.txt disallow', async () => {
    __setHttpTestDoubles({ fetch: fakeFetch({ 'https://blocked.example/robots.txt': { body: 'User-agent: *\nDisallow: /', type: 'text/plain' } }) });
    const res = await api.post('/api/jobs/extract').send({ url: 'https://blocked.example/jobs/1' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ROBOTS_DISALLOWED');
  });

  it('requires paste for LinkedIn and never fetches it', async () => {
    const f = fakeFetch({});
    __setHttpTestDoubles({ fetch: f });
    const res = await api.post('/api/jobs/extract').send({ url: 'https://www.linkedin.com/jobs/view/123' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PASTE_REQUIRED');
    expect(f.calls).toHaveLength(0);
  });

  it('blocks private-network URLs (SSRF guard)', async () => {
    __setHttpTestDoubles({ resolve: async () => ['127.0.0.1'] });
    const res = await api.post('/api/jobs/extract').send({ url: 'http://internal.local/admin' });
    expect(res.status).toBe(400);
  });

  it('parses pasted text with keyword fallback when AI is not configured', async () => {
    getAiProvider().configured = false;
    const res = await api.post('/api/jobs/extract').send({ text: JD });
    expect(res.status).toBe(200);
    expect(res.body.draft.source_type).toBe('manual');
    expect(res.body.draft.required_skills).toEqual(expect.arrayContaining(['Node.js', 'PostgreSQL', 'AWS', 'Docker']));
    expect(res.body.draft.experience_min).toBe(2);
    expect(res.body.warnings[0]).toMatch(/not configured/);
  });

  it('validates extract input', async () => {
    expect((await api.post('/api/jobs/extract').send({ text: 'too short' })).status).toBe(400);
  });
});

describe('jobs, companies and applications', () => {
  const job = (over = {}) => ({ title: 'Backend Engineer', description: JD, company: { name: 'Acme Technologies Pvt Ltd', website: 'https://www.acme.com' }, job_url: 'https://acme.com/jobs/1?utm=x', required_skills: ['Node.js'], ...over });

  it('saves a job, dedupes company and job URL, creates application', async () => {
    let res = await api.post('/api/jobs').send(job());
    expect(res.status).toBe(201);
    expect(res.body.company_name).toBe('Acme Technologies Pvt Ltd');
    expect(res.body.application_status).toBe('saved');
    expect(res.body.required_skills).toEqual(['Node.js']);
    const jobId = res.body.id;

    // Same URL (different query string) → duplicate
    res = await api.post('/api/jobs').send(job({ job_url: 'https://acme.com/jobs/1' }));
    expect(res.status).toBe(409);
    expect(res.body.error.details.job_id).toBe(jobId);

    // Same company by normalized name → reused
    res = await api.post('/api/jobs').send(job({ title: 'Frontend', job_url: 'https://acme.com/jobs/2', company: { name: 'ACME Technologies' } }));
    expect(res.status).toBe(201);
    const companies = await api.get('/api/companies');
    expect(companies.body).toHaveLength(1);
    expect(companies.body[0].domain).toBe('acme.com');
    expect(companies.body[0].job_count).toBe(2);

    // Extract reports existing job
    getAiProvider().configured = false;
    __setHttpTestDoubles({ fetch: fakeFetch({ 'https://acme.com/jobs/1': { body: `<main>${'<p>' + JD + '</p>'}</main>` } }) });
    res = await api.post('/api/jobs/extract').send({ url: 'https://acme.com/jobs/1' });
    expect(res.body.existing_job_id).toBe(jobId);
  });

  it('does not treat ATS domains as company domains', async () => {
    await api.post('/api/jobs').send(job({ company: { name: 'Foo', website: 'https://boards.greenhouse.io/foo' }, job_url: null }));
    await api.post('/api/jobs').send(job({ company: { name: 'Bar', website: 'https://boards.greenhouse.io/bar' }, job_url: null }));
    expect((await api.get('/api/companies')).body).toHaveLength(2);
  });

  it('lists, filters, updates and deletes jobs', async () => {
    const { body: j } = await api.post('/api/jobs').send(job());
    expect((await api.get('/api/jobs?search=acme')).body).toHaveLength(1);
    expect((await api.get('/api/jobs?search=zzz')).body).toHaveLength(0);
    expect((await api.get('/api/jobs?status=saved')).body).toHaveLength(1);
    const res = await api.patch(`/api/jobs/${j.id}`).send({ location: 'Remote' });
    expect(res.body.location).toBe('Remote');
    expect(res.body.required_skills).toEqual(['Node.js']);
    expect((await api.delete(`/api/jobs/${j.id}`)).status).toBe(204);
    expect((await api.get(`/api/jobs/${j.id}`)).status).toBe(404);
  });

  it('tracks application status history and interviews', async () => {
    const { body: j } = await api.post('/api/jobs').send(job());
    let res = await api.patch(`/api/applications/${j.application_id}`).send({ status: 'applied', notes: 'Applied via site' });
    expect(res.status).toBe(200);
    expect(res.body.applied_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(res.body.history.map((h) => h.to_status)).toEqual(['applied', 'saved']);
    res = await api.patch(`/api/applications/${j.application_id}`).send({ status: 'bogus' });
    expect(res.status).toBe(400);

    res = await api.post(`/api/applications/${j.application_id}/interviews`).send({ scheduled_at: '2099-01-10T10:00', round: 'Technical 1' });
    expect(res.status).toBe(201);
    const app = await api.get(`/api/applications/${j.application_id}`);
    expect(app.body.interviews).toHaveLength(1);
    expect(app.body.next_interview_at).toBeTruthy();
    expect((await api.delete(`/api/interviews/${res.body.id}`)).status).toBe(204);
    expect((await api.get('/api/applications?status=applied')).body).toHaveLength(1);
  });

  it('updates company details with validation', async () => {
    const { body: j } = await api.post('/api/jobs').send(job());
    let res = await api.patch(`/api/companies/${j.company_id}`).send({ github_org: 'acme-inc', linkedin_url: 'https://www.linkedin.com/company/acme' });
    expect(res.status).toBe(200);
    expect(res.body.github_org).toBe('acme-inc');
    res = await api.patch(`/api/companies/${j.company_id}`).send({ linkedin_url: 'https://www.linkedin.com/in/someone' });
    expect(res.status).toBe(400);
  });
});

describe('extraction helpers', () => {
  it('detects skills without false positives', () => {
    const s = detectSkills('Experience with Java, JavaScript, Go and C++. React Native a plus.');
    expect(s).toEqual(expect.arrayContaining(['Java', 'JavaScript', 'Go', 'C++', 'React Native']));
    expect(detectSkills('Good communication skills and going the extra mile')).not.toContain('Go');
  });
  it('detects experience ranges', () => {
    expect(detectExperience('requires 3+ years of experience')).toMatchObject({ min: 3, max: null });
    expect(detectExperience('2 - 5 years')).toMatchObject({ min: 2, max: 5 });
  });
  it('handles JSON-LD arrays and string orgs', () => {
    const html = `<script type="application/ld+json">[{"@type":"JobPosting","title":"QA","description":"Test things","hiringOrganization":"Initech"}]</script>`;
    expect(extractJsonLdJob(html, 'https://x.com')).toMatchObject({ title: 'QA', company_name: 'Initech' });
  });
});
