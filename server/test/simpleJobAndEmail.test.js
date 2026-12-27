import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured } from '../src/integrations/search/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { companyEmails, emailMatchesName, nameForEmail, emailsNearName } from '../src/services/discovery/emailFinder.js';
import { withHistory } from './profileHelpers.js';

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const html = (b) => new Response(b, { headers: { 'content-type': 'text/html' } });
function fakeNet({ serp = () => [], routes = {} } = {}) {
  const calls = { serper: [], urls: [] };
  const fn = async (url, opts = {}) => {
    calls.urls.push(url);
    if (url === 'https://google.serper.dev/search') {
      const { q } = JSON.parse(opts.body);
      calls.serper.push(q);
      return json({ organic: serp(q) });
    }
    if (routes[url]) return routes[url]();
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

const JD = `We are building the payments platform. You will design APIs in Go and PostgreSQL, run services on AWS, and mentor engineers.
Requirements:
- 4+ years of backend experience
- Go, PostgreSQL, Kafka
Remote within India. Full-time.`;

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeNet() });
  getAiProvider().configured = false;
});
afterEach(() => __setSearchConfigured(null));

describe('simplified job creation (company + role + JD)', () => {
  it('uses the user-typed company and role as authoritative and extracts everything else', async () => {
    const { body } = await api.post('/api/jobs/extract').send({ company_name: 'Acme Payments', title: 'Backend Engineer II', text: JD });
    const d = body.draft;
    expect(d.company.name).toBe('Acme Payments');
    expect(d.title).toBe('Backend Engineer II');
    expect(d.field_meta.title).toMatchObject({ status: 'explicit', confidence: 1, source: 'user' });
    expect(d).toMatchObject({ workplace_type: 'remote', employment_type: 'full_time', experience_min: 4, seniority_level: 'mid' });
    expect(d.required_skills).toEqual(expect.arrayContaining(['Go', 'PostgreSQL', 'Kafka', 'AWS']));
    expect(d.field_meta.salary_min.status).toBe('not_found');
    expect(d.salary_min).toBeNull();
    expect(body.warnings.join(' ')).not.toMatch(/Company name not found/);
  });

  it('saves a job from just the three inputs plus extracted fields', async () => {
    const { body: ex } = await api.post('/api/jobs/extract').send({ company_name: 'Acme Payments', title: 'Backend Engineer II', text: JD });
    const { company, ...draft } = ex.draft;
    const res = await api.post('/api/jobs').send({ ...draft, company: { name: 'Acme Payments' } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Backend Engineer II', company_name: 'Acme Payments', workplace_type: 'remote', application_status: 'saved' });
    expect(res.body.original_description).toBe(JD);
    // Minimal payload (no extracted fields) is also valid — nothing else is mandatory.
    const min = await api.post('/api/jobs').send({ title: 'SRE', description: JD, company: { name: 'Globex' } });
    expect(min.status).toBe(201);
  });

  it('requires a JD of reasonable length', async () => {
    expect((await api.post('/api/jobs/extract').send({ company_name: 'A', title: 'B', text: 'short' })).status).toBe(400);
  });

  it('fetches a JD from a URL without calling the AI, and refuses restricted sites', async () => {
    getAiProvider().configured = true;
    const page = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Data Engineer', description: '<p>Build pipelines with Python and Airflow for analytics teams across the company.</p>', hiringOrganization: { name: 'Globex' } })}</script>`;
    __setHttpTestDoubles({ fetch: fakeNet({ routes: { 'https://globex.com/careers/de': () => html(page) } }) });
    const res = await api.post('/api/jobs/fetch-description').send({ url: 'https://globex.com/careers/de' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Data Engineer', company_name: 'Globex', source_type: 'jsonld' });
    expect(res.body.description).toMatch(/Airflow/);
    expect(getAiProvider().calls).toHaveLength(0);
    const li = await api.post('/api/jobs/fetch-description').send({ url: 'https://www.linkedin.com/jobs/view/1' });
    expect(li.body.error.code).toBe('PASTE_REQUIRED');
  });
});

describe('email discovery without Hunter', () => {
  async function setup() {
    const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', description: JD, company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/7' });
    const mk = (full_name, designation, extra = {}) => api.post('/api/contacts').send({ company_id: job.company_id, job_id: job.id, full_name, designation, ...extra }).then((r) => r.body);
    return { job, priya: await mk('Priya Rao', 'Engineering Manager'), ravi: await mk('Ravi Kumar', 'SDE II'), sara: await mk('Sara Lee', 'Tech Lead', { email: 'sara@acme.com' }) };
  }

  it('finds company-domain emails, attributes them to people, labels status and explains misses', async () => {
    const SERP = (q) => {
      if (q.includes('"Priya Rao"')) return [{ title: 'Speakers — Acme', link: 'https://acme.com/events/devday', snippet: 'Priya Rao, Engineering Manager — priya.rao@acme.com' }];
      if (q.includes('"software engineer"'))
        return [
          { title: 'Conf talk', link: 'https://conf.example/talks', snippet: 'Talk by Nina Patel <nina.patel@acme.com>, Senior Software Engineer at Acme. Also j.smith@acme.com and someone@gmail.com' },
          { title: 'Jobs at Acme', link: 'https://acme.com/careers', snippet: 'Send your CV to careers@acme.com or info@acme.com' },
        ];
      return [];
    };
    // The company page itself is fetched; the search result for it is only a snippet (M7.1: a snippet is never "verified").
    const devday = () => new Response('<html><body><h1>DevDay speakers</h1><p>Priya Rao, Engineering Manager — priya.rao@acme.com</p></body></html>', { headers: { 'content-type': 'text/html' } });
    __setHttpTestDoubles({ fetch: fakeNet({ serp: SERP, routes: { 'https://acme.com/events/devday': devday } }) });
    const { job, priya, ravi, sara } = await setup();
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['email_search'] });
    expect(res.status).toBe(200);
    const r = res.body.results[0];
    expect(r.source).toBe('email_search');
    expect(r.notes.join(' ')).toMatch(/other domains ignored/);
    expect(r.notes.join(' ')).toMatch(/not clearly tied to a named person/);
    const by = Object.fromEntries(res.body.contacts.linked.map((c) => [c.full_name, c]));
    // Existing contact gets an email published on the company's own site → verified
    expect(by['Priya Rao']).toMatchObject({ id: priya.id, email: 'priya.rao@acme.com', email_status: 'verified_public', email_source_url: 'https://acme.com/events/devday' });
    // New person found with an email on a third-party page → public but unverified
    expect(by['Nina Patel']).toMatchObject({ email: 'nina.patel@acme.com', email_status: 'public_unverified', review_status: 'pending' });
    expect(by['Acme hiring inbox'].email).toBe('careers@acme.com');
    // Miss is explained; existing confirmed email untouched
    expect(by['Ravi Kumar'].email).toBeNull();
    expect(by['Ravi Kumar'].email_search_note).toMatch(/no published @acme.com address/);
    expect(by['Sara Lee']).toMatchObject({ id: sara.id, email: 'sara@acme.com', email_status: 'user_confirmed' });
    expect(Object.values(by).some((c) => /gmail|info@|j\.smith/.test(c.email || ''))).toBe(false);
    // Sendability: verified + approved → yes; public_unverified → no
    await api.post(`/api/contacts/${by['Nina Patel'].id}/review`).send({ review_status: 'approved' });
    const nina = (await api.get(`/api/contacts/${by['Nina Patel'].id}`)).body;
    expect(nina.can_email).toBe(false);
    expect((await api.get(`/api/contacts/${priya.id}`)).body.can_email).toBe(true);

    // Re-run: no duplicates
    const again = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['email_search'] });
    expect(again.body.results[0].created).toBe(0);
    expect(again.body.contacts.linked.filter((c) => c.full_name === 'Nina Patel')).toHaveLength(1);
    void ravi;
  });

  it('explains when the company domain is unknown or search is not configured', async () => {
    const { body: job } = await api.post('/api/jobs').send({ title: 'X', description: JD, company: { name: 'NoSite' }, job_url: 'https://x.com/1' });
    let res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['email_search'] });
    expect(res.body.results[0].notes[0]).toMatch(/domain unknown/);
    __setSearchConfigured(false);
    const s = await setup();
    res = await api.post(`/api/jobs/${s.job.id}/discover`).send({ sources: ['email_search', 'job_posting'] });
    expect(res.body.results.find((r) => r.source === 'email_search').notes.join(' ')).toMatch(/No search provider configured — only company pages/);
    expect(res.body.results.find((r) => r.source === 'job_posting').status).toBe('ok'); // other sources still run
  });

  it('email search runs after people discovery so it can look up the people just found', async () => {
    const SERP = (q) => {
      if (q.startsWith('site:linkedin.com/in "Engineering Manager"')) return [withHistory({ title: 'Omar Haddad - Engineering Manager - Acme | LinkedIn', link: 'https://www.linkedin.com/in/omar-h', snippet: 'Engineering Manager at Acme' })];
      if (q.includes('"Omar Haddad"')) return [{ title: 'Acme blog', link: 'https://acme.com/blog/team', snippet: 'Written by Omar Haddad (ohaddad@acme.com)' }];
      return [];
    };
    const net = fakeNet({ serp: SERP });
    __setHttpTestDoubles({ fetch: net });
    const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', description: JD, company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/8' });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['email_search', 'linkedin_search'] });
    expect(res.body.results.map((r) => r.source)).toEqual(['linkedin_search', 'email_search']);
    const omar = res.body.contacts.linked.find((c) => c.full_name === 'Omar Haddad');
    // Seen only in a search snippet (the page itself wasn't fetched) → public, not verified (M7.1 trust correction).
    expect(omar).toMatchObject({ linkedin_url: 'https://www.linkedin.com/in/omar-h', email: 'ohaddad@acme.com', email_status: 'public_unverified' });
  });

  it('records a reason for contacts no email step looked at', async () => {
    __setHttpTestDoubles({ fetch: fakeNet({ serp: (q) => (q.includes('"Engineering Manager"') ? [withHistory({ title: 'Li Wei - Engineering Manager - Acme | LinkedIn', link: 'https://www.linkedin.com/in/li-wei', snippet: 'Acme' })] : []) }) });
    const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', description: JD, company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/9' });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(res.body.contacts.linked[0].email_search_note).toMatch(/Email search not run/);
  });
});

describe('email finder helpers', () => {
  it('matches only company-domain, non-noise emails', () => {
    expect(companyEmails('a.b@acme.com x@eu.acme.com info@acme.com logo@2x.png me@gmail.com', 'acme.com')).toEqual(['a.b@acme.com', 'x@eu.acme.com']);
  });
  it('attributes emails to names without generating any', () => {
    for (const e of ['priya.rao@acme.com', 'priyarao@acme.com', 'prao@acme.com', 'rao.priya@acme.com', 'priya_rao@acme.com', 'priya@acme.com']) expect([e, emailMatchesName(e, 'Priya Rao')]).toEqual([e, true]);
    expect(emailMatchesName('jsmith@acme.com', 'Priya Rao')).toBe(false);
    expect(nameForEmail('Contact Nina Patel <nina.patel@acme.com>', 'nina.patel@acme.com')).toBe('Nina Patel');
    expect(nameForEmail('Contact Nina Patel <hello.world@acme.com>', 'hello.world@acme.com')).toBeNull();
    expect(emailsNearName('Team: Omar Haddad — omar@acme.com', 'Omar Haddad', 'acme.com')).toEqual(['omar@acme.com']);
  });
});
