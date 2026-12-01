import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured } from '../src/integrations/search/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { designationNear } from '../src/services/discovery/sources/emailSearch.js';

const json = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
const html = (b) => new Response(b, { headers: { 'content-type': 'text/html' } });
function net(routes = {}, serp = () => []) {
  return async (url, opts = {}) => {
    if (url === 'https://google.serper.dev/search') return json({ organic: serp(JSON.parse(opts.body).q) });
    if (routes[url]) return routes[url]();
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
}
const BODY = '<main><h1>Senior Backend Engineer</h1><p>Acme is hiring a Senior Backend Engineer to build payment APIs in Go and PostgreSQL. 5+ years of experience. Remote. Full-time. Benefits: health insurance and learning budget for every engineer on the team.</p></main>';

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: net() });
  getAiProvider().configured = false;
});
afterEach(() => __setSearchConfigured(null));

describe('URL-only job creation', () => {
  it('extracts company, title, website and details from a careers page URL alone', async () => {
    const page = `<html><head><title>Senior Backend Engineer at Acme | Careers</title></head><body>${BODY}</body></html>`;
    __setHttpTestDoubles({ fetch: net({ 'https://careers.acme.com/jobs/42': () => html(page) }) });
    const { body } = await api.post('/api/jobs/extract').send({ url: 'https://careers.acme.com/jobs/42' });
    expect(body.draft.company).toEqual({ name: 'Acme', website: 'https://acme.com' });
    expect(body.draft.title).toBe('Senior Backend Engineer');
    expect(body.draft).toMatchObject({ workplace_type: 'remote', employment_type: 'full_time', experience_min: 5, job_url: 'https://careers.acme.com/jobs/42' });
    expect(body.draft.required_skills).toEqual(expect.arrayContaining(['Go', 'PostgreSQL']));
    // Save as-is → company domain is set (source: url) so email discovery can run
    const { company, ...draft } = body.draft;
    const saved = await api.post('/api/jobs').send({ ...draft, company });
    expect(saved.status).toBe(201);
    expect(saved.body.company_domain).toBe('acme.com');
    expect((await api.get(`/api/companies/${saved.body.company_id}`)).body.domain_source).toBe('provided');
  });

  it('reads the company name from the hosted Lever page when the API lacks it', async () => {
    const id = '0f3e1a2b-1111-2222-3333-444455556666';
    __setHttpTestDoubles({
      fetch: net({
        [`https://api.lever.co/v0/postings/acme-labs/${id}`]: () => json({ id, text: 'Platform Engineer', categories: { location: 'Remote' }, descriptionPlain: 'Build our platform in Go and Kubernetes for the whole engineering organisation, with on-call ownership.', lists: [], hostedUrl: `https://jobs.lever.co/acme-labs/${id}` }),
        [`https://jobs.lever.co/acme-labs/${id}`]: () => html('<html><head><meta property="og:site_name" content="Acme Labs Inc"><title>Acme Labs Inc - Platform Engineer</title></head><body></body></html>'),
      }),
    });
    const { body } = await api.post('/api/jobs/extract').send({ url: `https://jobs.lever.co/acme-labs/${id}` });
    expect(body.draft.company.name).toBe('Acme Labs Inc');
    expect(body.draft.field_meta.company_name.status).toBe('explicit');
    expect(body.warnings.join(' ')).not.toMatch(/guessed from the URL/);
  });

  it('fails clearly when the URL cannot be read, so the UI can offer manual paste', async () => {
    const res = await api.post('/api/jobs/extract').send({ url: 'https://jobs.example.org/react-app' });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/HTTP 404|Paste/);
  });
});

describe('company domain resolution', () => {
  it('learns the domain from the JD, or from web search, before discovery', async () => {
    let { body: job } = await api.post('/api/jobs').send({ title: 'SRE', description: 'Join us at Acme Payments. Questions: talent@acmepay.com. We run Kubernetes on AWS.', company: { name: 'Acme Payments' } });
    expect(job.company_domain).toBe('acmepay.com');

    __setHttpTestDoubles({ fetch: net({}, (q) => (q.includes('official website') ? [{ title: 'LinkedIn', link: 'https://www.linkedin.com/company/globex' }, { title: 'Globex', link: 'https://www.globex.io/' }] : [])) });
    ({ body: job } = await api.post('/api/jobs').send({ title: 'SRE', description: 'We run Kubernetes on AWS and need someone to own reliability.', company: { name: 'Globex Corporation' } }));
    expect(job.company_domain).toBeNull(); // no search at save time
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['job_posting'] });
    expect(res.body.domain).toMatchObject({ domain: 'globex.io', source: 'search' });
  });
});

describe('email discovery without any search provider', () => {
  it('reads people and emails from company directory pages', async () => {
    __setSearchConfigured(false);
    const team = '<html><body><h2>Our team</h2><p>Ana Gomez, Engineering Manager — ana.gomez@acme.com</p><p>Press: press@acme.com</p><p>Partner: bob@vendor.com</p></body></html>';
    __setHttpTestDoubles({ fetch: net({ 'https://acme.com/team': () => html(team) }) });
    const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', description: 'Build APIs in Go for the payments team at Acme. Remote role.', company: { name: 'Acme', website: 'https://acme.com' } });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['email_search'] });
    const ana = res.body.contacts.linked.find((c) => c.full_name === 'Ana Gomez');
    expect(ana).toMatchObject({ email: 'ana.gomez@acme.com', email_status: 'verified_public', designation: 'Engineering Manager', role_level: 'engineering_manager' });
    expect(ana.sources[0].source_type).toBe('company_website');
    const notes = res.body.results[0].notes.join(' ');
    expect(notes).toMatch(/scanned 1 company page/);
    expect(notes).toMatch(/No search provider configured/);
    expect(notes).toMatch(/other domains ignored/);
  });

  it('parses designations next to names', () => {
    expect(designationNear('Ana Gomez, Engineering Manager — ana@acme.com', 'Ana Gomez')).toBe('Engineering Manager');
    expect(designationNear('Talk by Raj Iyer (Staff Engineer) at DevConf', 'Raj Iyer')).toBe('Staff Engineer');
    expect(designationNear('Ana Gomez, Bengaluru', 'Ana Gomez')).toBeNull();
  });
});
