import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured } from '../src/integrations/search/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { classifyLevel, isExcludedLevel } from '../src/services/contacts/roles.js';
import { assessProfile } from '../src/services/discovery/sources/linkedinSearch.js';
import { articleAuthors } from '../src/services/discovery/sources/blog.js';
import { publicEmailStatus } from '../src/services/discovery/email.js';
import { withHistory, nowAt } from './profileHelpers.js';

const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const html = (b) => new Response(b, { headers: { 'content-type': 'text/html' } });
const li = (title, slug, snippet = '') => withHistory({ title, link: `https://www.linkedin.com/in/${slug}`, snippet });

/** Fake network. `serp(query)` returns organic results; `routes` map URL → Response factory. */
function fakeNet({ serp = () => [], routes = {}, serperStatus = 200 } = {}) {
  const calls = { serper: [], urls: [] };
  const fn = async (url, opts = {}) => {
    calls.urls.push(url);
    if (url === 'https://google.serper.dev/search') {
      const { q } = JSON.parse(opts.body);
      calls.serper.push(q);
      return serperStatus === 200 ? json({ organic: serp(q) }) : json({ message: 'err' }, serperStatus);
    }
    if (routes[url]) return routes[url]();
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

async function makeJob(over = {}) {
  const res = await api.post('/api/jobs').send({ title: 'Senior Backend Engineer', department: 'Payments', job_category: 'backend', seniority_level: 'senior', description: 'Build payment APIs in Go.', required_skills: ['Go'], company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/1', ...over });
  return res.body;
}

const SERP = (q) => {
  if (q.includes('"Engineering Manager"'))
    return [
      li('Priya Rao - Engineering Manager, Payments - Acme | LinkedIn', 'priya-rao', 'Engineering Manager at Acme · Location: Bengaluru'),
      li('John Boss - CTO - Acme | LinkedIn', 'john-boss', 'CTO at Acme'),
      li('Old Timer - Engineering Manager - Globex | LinkedIn', 'old-timer', 'Engineering Manager at Globex. Former Acme engineer.'),
      li('Ex Person - Engineering Manager | LinkedIn', 'ex-person', 'Previously at Acme, now at Initech'),
      { title: 'Acme | LinkedIn', link: 'https://www.linkedin.com/company/acme', snippet: 'Acme company page' },
    ];
  if (q.includes('"SDE II"')) return [li('Ravi Kumar - SDE II - Acme | LinkedIn', 'ravi-kumar', 'SDE II at Acme. Backend, Go.'), li('Priya Rao - Engineering Manager - Acme | LinkedIn', 'priya-rao', 'Acme')];
  if (q.includes('"Technical Lead"')) return [li('Sara Lee - Technical Lead - Acme | LinkedIn', 'sara-lee', 'Tech lead at Acme payments platform')];
  return [];
};

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeNet() });
  getAiProvider().configured = false;
});
afterEach(() => __setSearchConfigured(null));

describe('role classification', () => {
  it('assigns levels by priority and excludes executives, HR and sales', () => {
    const cases = {
      'Engineering Manager, Payments': 'engineering_manager', 'Software Engineering Manager': 'engineering_manager', 'Hiring Manager - Platform': 'hiring_manager',
      'Technical Lead': 'tech_lead', 'Team Lead': 'tech_lead', 'Staff Software Engineer': 'tech_lead', 'Senior Software Engineer': 'senior_engineer',
      'SDE II': 'engineer_ii', 'Software Engineer II': 'engineer_ii', 'Backend Engineer': 'engineer', 'SDE I': 'engineer_i', 'Associate Software Engineer': 'engineer_i',
      'Junior Software Engineer': 'engineer_i', CTO: 'executive', 'Co-Founder & CEO': 'executive', 'Managing Director': 'executive', 'HR Executive': 'hr',
      'Marketing Manager': 'sales_marketing', 'Account Executive': 'sales_marketing', 'Technical Recruiter': 'recruiter',
    };
    for (const [d, level] of Object.entries(cases)) expect([d, classifyLevel(d)]).toEqual([d, level]);
    expect(isExcludedLevel('executive')).toBe(true);
    expect(isExcludedLevel('engineering_manager')).toBe(false);
  });
});

describe('LinkedIn profiles via search', () => {
  it('parses results, requires current company association, excludes executives, dedupes and ranks', async () => {
    const net = fakeNet({ serp: SERP });
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob();
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(res.status).toBe(200);
    expect(net.calls.serper.every((q) => q.startsWith('site:linkedin.com/in "') && q.includes('"Acme"'))).toBe(true);
    expect(net.calls.serper.length).toBeGreaterThanOrEqual(10); // many role/seniority variations
    expect(net.calls.urls.some((u) => /linkedin\.com/.test(u))).toBe(false); // LinkedIn itself is never fetched
    const linked = res.body.contacts.linked;
    expect(linked.map((c) => c.full_name).sort()).toEqual(['Priya Rao', 'Ravi Kumar', 'Sara Lee']);
    expect(res.body.results[0].notes.join(' ')).toMatch(/1 executive/);
    const priya = linked.find((c) => c.full_name === 'Priya Rao');
    expect(priya).toMatchObject({ role_level: 'engineering_manager', priority: 1, linkedin_url: 'https://www.linkedin.com/in/priya-rao', location: 'Bengaluru', email: null, email_status: 'none', review_status: 'pending', can_email: false });
    expect(priya.sources[0]).toMatchObject({ source_type: 'search_api', source_url: 'https://www.linkedin.com/in/priya-rao' });
    expect(linked[0].full_name).toBe('Priya Rao'); // EM on the Payments team ranks first
    expect(linked.find((c) => c.full_name === 'Ravi Kumar').role_level).toBe('engineer_ii');
  });

  it('keeps executives only when explicitly included', async () => {
    __setHttpTestDoubles({ fetch: fakeNet({ serp: SERP }) });
    const job = await makeJob();
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'], include_excluded: true });
    const cto = res.body.contacts.linked.find((c) => c.full_name === 'John Boss');
    expect(cto).toMatchObject({ role_level: 'executive', excluded: true });
    // M7.5: relevance is 0–100; a role the job's targeting leaves out gets no role points.
    expect(cto.relevance_score).toBeLessThan(30);
    expect(cto.relevance.components.find((c) => c.key === 'role')).toMatchObject({ points: 0, status: 'mismatch' });
  });

  it('re-discovery merges without duplicates and never downgrades a confirmed contact', async () => {
    __setHttpTestDoubles({ fetch: fakeNet({ serp: SERP }) });
    const job = await makeJob();
    const { body: manual } = await api.post('/api/contacts').send({ company_id: job.company_id, full_name: 'Priya Rao', designation: 'Engineering Manager, Payments Platform', linkedin_url: 'https://linkedin.com/in/Priya-Rao/', email: 'priya@acme.com' });
    await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    const again = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(again.body.results[0].created).toBe(0);
    const all = (await api.get(`/api/contacts?company_id=${job.company_id}`)).body;
    expect(all.filter((c) => c.full_name === 'Priya Rao')).toHaveLength(1);
    const p = (await api.get(`/api/contacts/${manual.id}`)).body;
    expect(p).toMatchObject({ designation: 'Engineering Manager, Payments Platform', email: 'priya@acme.com', email_status: 'user_confirmed', verification_status: 'user_provided', review_status: 'approved', location: 'Bengaluru' });
    expect(p.sources.map((s) => s.source_type).sort()).toEqual(['manual', 'search_api']);
  });

  it('handles search failures and missing configuration with partial results', async () => {
    const job = await makeJob();
    __setHttpTestDoubles({ fetch: fakeNet({ serperStatus: 500 }) });
    let res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search', 'job_posting'] });
    expect(res.status).toBe(200);
    expect(res.body.results[0].status).toBe('partial');
    expect(res.body.results[0].notes.join(' ')).toMatch(/Query failed/);
    expect(res.body.results[1].status).toBe('ok');

    __setHttpTestDoubles({ fetch: fakeNet({ serperStatus: 429 }) });
    res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(res.body.results[0].notes.filter((n) => n.startsWith('Query failed'))).toHaveLength(1); // stops after a rate limit

    __setSearchConfigured(false);
    res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(res.body.results[0].notes[0]).toMatch(/No search provider configured/);
    expect((await api.get('/api/discovery/sources')).body.sources.find((s) => s.type === 'linkedin_search').available).toBe(false);
  });

  it('rejects non-profile URLs, invalid names, other companies and a title without a work history', () => {
    const co = { name: 'Acme' };
    const assess = (title, url, snippet = '') => assessProfile({ title, url, snippet }, co);
    expect(assess('Acme | LinkedIn', 'https://linkedin.com/company/acme')).toBeNull();
    expect(assess('Jane Doe - SWE - Initech | LinkedIn', 'https://linkedin.com/in/jd', nowAt('Jane Doe', 'SWE', 'Initech')).reason).toBe('other_company');
    expect(assess('Jane Doe - Software Engineer at Acme | LinkedIn', 'https://in.linkedin.com/in/jd').reason).toBe('no_history');
    expect(assess('Jane Doe - Software Engineer at Acme | LinkedIn', 'https://in.linkedin.com/in/jd?trk=x', nowAt('Jane Doe', 'Software Engineer')).candidate).toMatchObject({ full_name: 'Jane Doe', designation: 'Software Engineer', linkedin_url: 'https://in.linkedin.com/in/jd' });
  });
});

describe('email discovery and verification states', () => {
  it('classifies public emails by where they were published', () => {
    expect(publicEmailStatus('a@acme.com', { companyDomain: 'acme.com', sourceUrl: 'https://acme.com/team' })).toBe('verified_public');
    expect(publicEmailStatus('a@gmail.com', { companyDomain: 'acme.com', sourceUrl: 'https://acme.com/team' })).toBe('public_unverified');
    expect(publicEmailStatus('a@acme.com', { companyDomain: 'acme.com', sourceUrl: 'https://github.com/a' })).toBe('public_unverified');
    expect(publicEmailStatus(null, { companyDomain: 'acme.com' })).toBe('none');
  });

  it('Hunter lookup (per-contact, M7.3): provider results are at most public, pattern guesses inferred, none sendable until you confirm', async () => {
    const hunterFor = { Priya: { email: 'priya@acme.com', score: 96, sources: [{ uri: 'https://acme.com/about' }], verification: { status: 'valid' } }, Ravi: { email: 'ravi@acme.com', sources: [{ uri: 'https://blog.example/x' }], verification: { status: 'accept_all' } }, Sara: { email: 'sara.lee@acme.com', sources: [], verification: { status: 'valid' } } };
    const net = fakeNet({ serp: SERP });
    const hunterCalls = [];
    const fetch = async (url, opts) => {
      if (url.startsWith('https://api.hunter.io/v2/email-finder')) {
        hunterCalls.push(url);
        expect(opts.headers['X-API-KEY']).toBe('test-hunter-key-not-real');
        expect(url).not.toContain('api_key');
        return json({ data: hunterFor[new URL(url).searchParams.get('first_name')] || {} });
      }
      return net(url, opts);
    };
    __setHttpTestDoubles({ fetch });
    const job = await makeJob();
    // Discovery never calls an email finder, even when an old client asks for it.
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'], email_lookup: true });
    expect(hunterCalls).toEqual([]);
    expect(res.body.results.find((r) => r.source === 'email_lookup')).toMatchObject({ status: 'unavailable' });
    const ids = Object.fromEntries(res.body.contacts.linked.map((c) => [c.full_name, c.id]));
    // Per-contact action, with Hunter consent.
    await api.patch('/api/settings').send({ hunter_consent: true });
    for (const name of ['Priya Rao', 'Ravi Kumar', 'Sara Lee']) expect((await api.post(`/api/contacts/${ids[name]}/find-email`).send({ provider: 'hunter', confirm: true })).status).toBe(200);
    expect(hunterCalls).toHaveLength(3);
    const by = Object.fromEntries((await api.get(`/api/contacts?company_id=${job.company_id}`)).body.map((c) => [c.full_name, c]));
    // Hunter says "public + valid", but a data provider's word (or a deliverability result) never makes an email verified.
    expect(by['Priya Rao']).toMatchObject({ email: 'priya@acme.com', email_status: 'public_unverified', email_source_url: 'https://acme.com/about' });
    expect(by['Ravi Kumar'].email_status).toBe('public_unverified');
    expect(by['Sara Lee'].email_status).toBe('inferred');
    // Approve all: none becomes sendable on the provider's word alone
    for (const name of Object.keys(ids)) await api.post(`/api/contacts/${ids[name]}/review`).send({ review_status: 'approved' });
    const after = Object.fromEntries((await api.get(`/api/contacts?company_id=${job.company_id}`)).body.filter((c) => ['Priya Rao', 'Ravi Kumar', 'Sara Lee'].includes(c.full_name)).map((c) => [c.full_name, c.can_email]));
    expect(after).toEqual({ 'Priya Rao': false, 'Ravi Kumar': false, 'Sara Lee': false });
    // User confirms the public-but-unverified one → becomes sendable
    const r = await api.patch(`/api/contacts/${ids['Ravi Kumar']}`).send({ email_status: 'user_confirmed' });
    expect(r.body.can_email).toBe(true);
  });
});

describe('blog and GitHub sources', () => {
  it('finds engineering blog authors with titles from JSON-LD', async () => {
    const index = '<html><body><article><h2><a href="/engineering/scaling-payments">Scaling payments</a></h2></article></body></html>';
    const post = `<html><head><title>Scaling payments</title><script type="application/ld+json">${JSON.stringify({ '@type': 'BlogPosting', author: [{ '@type': 'Person', name: 'Nina Patel', jobTitle: 'Staff Engineer' }, { name: 'Acme Engineering Team' }] })}</script></head></html>`;
    __setHttpTestDoubles({ fetch: fakeNet({ routes: { 'https://acme.com/engineering': () => html(index), 'https://acme.com/engineering/scaling-payments': () => html(post) } }) });
    const job = await makeJob();
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['blog'] });
    const nina = res.body.contacts.linked.find((c) => c.full_name === 'Nina Patel');
    expect(nina).toMatchObject({ designation: 'Staff Engineer', role_level: 'tech_lead' });
    expect(nina.sources[0]).toMatchObject({ source_type: 'blog', source_url: 'https://acme.com/engineering/scaling-payments' });
    expect(res.body.contacts.linked).toHaveLength(1); // the team byline is not a person
    expect(articleAuthors('<meta name="author" content="Lee Wong">')).toEqual([{ full_name: 'Lee Wong', designation: null }]);
  });

  it('includes repo contributors only when their profile names the company', async () => {
    const gh = 'https://api.github.com';
    const routes = {
      [`${gh}/orgs/acme/public_members?per_page=15`]: () => json([]),
      [`${gh}/orgs/acme/repos?sort=pushed&per_page=3&type=public`]: () => json([{ name: 'api', fork: false }]),
      [`${gh}/repos/acme/api/contributors?per_page=10`]: () => json([{ login: 'emp', type: 'User' }, { login: 'outsider', type: 'User' }, { login: 'bot', type: 'Bot' }]),
      [`${gh}/users/emp`]: () => json({ login: 'emp', name: 'Emma Park', company: '@acme', email: 'emma@acme.com', bio: 'Senior Software Engineer', html_url: 'https://github.com/emp' }),
      [`${gh}/users/outsider`]: () => json({ login: 'outsider', name: 'Out Sider', company: 'Globex', html_url: 'https://github.com/outsider' }),
    };
    __setHttpTestDoubles({ fetch: fakeNet({ routes }) });
    const job = await makeJob();
    await api.patch(`/api/companies/${job.company_id}`).send({ github_org: 'acme' });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['github'] });
    expect(res.body.contacts.linked.map((c) => c.full_name)).toEqual(['Emma Park']);
    expect(res.body.contacts.linked[0]).toMatchObject({ email_status: 'public_unverified', role_level: 'senior_engineer' });
    expect(res.body.results[0].notes.join(' ')).toMatch(/1 contributors skipped/);
  });
});

describe('AI relevance ranking', () => {
  it('blends AI relevance with the rule score and keeps rules if AI fails', async () => {
    __setHttpTestDoubles({ fetch: fakeNet({ serp: SERP }) });
    getAiProvider().configured = true;
    const job = await makeJob();
    const ai = getAiProvider();
    // first run: AI ranks Ravi highest
    ai.enqueue({ contacts: [] }); // placeholder consumed below
    ai.reset();
    const { body: first } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'], ai_rank: false });
    const ids = Object.fromEntries(first.contacts.linked.map((c) => [c.full_name, c.id]));
    // D6: asking for AI ranking without the separate consent sends nothing to the AI.
    const callsBefore = ai.calls.length;
    const { body: noConsent } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'], ai_rank: true });
    expect(noConsent.results.at(-1)).toMatchObject({ source: 'ai_rank', status: 'unavailable' });
    expect(noConsent.results.at(-1).notes.join(' ')).toMatch(/AI processing of contact data is off/);
    expect(ai.calls.length).toBe(callsBefore);
    await api.patch('/api/settings').send({ ai_contact_consent: true });

    ai.enqueue({ contacts: [{ id: ids['Ravi Kumar'], relevance: 1, reason: 'SDE II on Acme backend, matches Go' }, { id: ids['Priya Rao'], relevance: 0.2, reason: 'manager' }] });
    const { body } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'], ai_rank: true });
    expect(body.results.at(-1)).toMatchObject({ source: 'ai_rank', status: 'ok', found: 2 });
    const ravi = body.contacts.linked.find((c) => c.full_name === 'Ravi Kumar');
    expect(ravi.relevance_reason).toMatch(/AI: SDE II on Acme backend/);
    expect(ai.calls.at(-1).prompt).not.toMatch(/Jane Doe|profile/i); // no candidate profile data is sent

    ai.enqueue(new Error('boom'));
    ai.enqueue(new Error('boom'));
    const { body: b2 } = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'], ai_rank: true });
    expect(b2.results.at(-1).status).toBe('error');
    expect(b2.contacts.linked).toHaveLength(3);
  });
});
