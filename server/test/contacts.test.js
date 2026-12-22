import { describe, it, expect, beforeEach } from 'vitest';
import { api } from './helpers.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { getAiProvider } from '../src/ai/index.js';
import { classifyRole } from '../src/services/contacts/roles.js';
import { jobRelevance } from '../src/services/contacts/scoring/relevance.js';

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const r = routes[url] ?? (url.endsWith('/robots.txt') ? { status: 404, body: '' } : { status: 404, body: 'nf' });
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status ?? 200, headers: { 'content-type': typeof r.body === 'string' ? 'text/html' : 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}

const JD = 'We are hiring a Backend Engineer (Platform team) with Node.js and PostgreSQL. Questions? Reach out to Priya Sharma, Technical Recruiter, at priya.sharma@acme.com or careers@acme.com.';

async function makeJob(over = {}) {
  const res = await api.post('/api/jobs').send({ title: 'Backend Engineer', department: 'Platform', description: JD, required_skills: ['Node.js', 'PostgreSQL'], company: { name: 'Acme', website: 'https://acme.com' }, job_url: 'https://acme.com/jobs/1', ...over });
  return res.body;
}

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeFetch({}) });
  getAiProvider().configured = true;
});

describe('manual contacts', () => {
  it('creates a user-provided approved contact with a manual source, eligible for email', async () => {
    const job = await makeJob();
    const res = await api.post('/api/contacts').send({ company_id: job.company_id, job_id: job.id, full_name: 'Rahul Verma', designation: 'Engineering Manager, Platform', linkedin_url: 'https://www.linkedin.com/in/rahul-verma/', email: 'Rahul@Acme.com' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ verification_status: 'user_provided', email_status: 'user_confirmed', review_status: 'approved', role_category: 'engineering_manager', role_level: 'engineering_manager', email: 'rahul@acme.com', can_email: true });
    expect(res.body.sources[0].source_type).toBe('manual');
    expect(res.body.jobs[0].relevance_score).toBeGreaterThan(50); // 0–100 since M7.5
  });

  it('blocks duplicates by LinkedIn/email and warns on same name', async () => {
    const job = await makeJob();
    const base = { company_id: job.company_id, full_name: 'Rahul Verma', linkedin_url: 'https://linkedin.com/in/rahul-verma' };
    await api.post('/api/contacts').send(base);
    let res = await api.post('/api/contacts').send({ ...base, full_name: 'R. Verma', linkedin_url: 'https://www.linkedin.com/in/Rahul-Verma?x=1' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE_CONTACT');
    res = await api.post('/api/contacts').send({ company_id: job.company_id, full_name: 'rahul verma' });
    expect(res.body.error.code).toBe('POSSIBLE_DUPLICATE');
    res = await api.post('/api/contacts').send({ company_id: job.company_id, full_name: 'rahul verma', force: true });
    expect(res.status).toBe(201);
  });

  it('rejects non-profile LinkedIn URLs', async () => {
    const job = await makeJob();
    const res = await api.post('/api/contacts').send({ company_id: job.company_id, full_name: 'Some One', linkedin_url: 'https://www.linkedin.com/company/acme' });
    expect(res.status).toBe(400);
  });

  it('inferred emails are never eligible; user-edited email becomes user_confirmed', async () => {
    const job = await makeJob();
    const { body: c } = await api.post('/api/contacts').send({ company_id: job.company_id, full_name: 'Jane Roe' });
    let res = await api.patch(`/api/contacts/${c.id}`).send({ email: 'jane@acme.com', email_status: 'inferred' });
    expect(res.body.can_email).toBe(false);
    expect(res.body.email_block_reason).toMatch(/inferred/);
    res = await api.patch(`/api/contacts/${c.id}`).send({ email: 'jane.roe@acme.com' });
    expect(res.body.email_status).toBe('user_confirmed');
    expect(res.body.can_email).toBe(true);
    res = await api.post(`/api/contacts/${c.id}/review`).send({ review_status: 'rejected' });
    expect(res.body.can_email).toBe(false);
  });
});

describe('discovery', () => {
  it('job posting: grounded AI names, attributes personal email, adds team inbox, drops hallucinations', async () => {
    const job = await makeJob();
    await api.patch('/api/settings').send({ ai_contact_consent: true }); // D6: AI reads names from pages only with consent
    getAiProvider().enqueue({ people: [{ full_name: 'Priya Sharma', designation: 'Technical Recruiter' }, { full_name: 'John Fabricated', designation: 'CTO' }] });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['job_posting'] });
    expect(res.status).toBe(200);
    const r = res.body.results[0];
    expect(r.status).toBe('ok');
    expect(r.notes.join(' ')).toMatch(/dropped/);
    const names = res.body.contacts.linked.map((c) => c.full_name);
    expect(names).toContain('Priya Sharma');
    expect(names).not.toContain('John Fabricated');
    const priya = res.body.contacts.linked.find((c) => c.full_name === 'Priya Sharma');
    expect(priya).toMatchObject({ email: 'priya.sharma@acme.com', email_status: 'verified_public', verification_status: 'verified_public', review_status: 'pending', role_category: 'recruiter', can_email: false });
    expect(priya.sources[0].source_type).toBe('job_posting');
    expect(names.some((n) => /hiring inbox/.test(n))).toBe(true);
    // ranking: recruiter first
    expect(res.body.contacts.linked[0].full_name).toBe('Priya Sharma');

    // Re-running does not duplicate
    getAiProvider().enqueue({ people: [{ full_name: 'Priya Sharma', designation: 'Technical Recruiter' }] });
    const again = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['job_posting'] });
    expect(again.body.results[0].created).toBe(0);
    expect(again.body.contacts.linked).toHaveLength(2);
  });

  it('team page: JSON-LD + AI people, LinkedIn association, respects missing pages', async () => {
    const job = await makeJob();
    await api.patch('/api/settings').send({ ai_contact_consent: true });
    const html = `<html><body><script type="application/ld+json">{"@type":"Person","name":"Ana Gomez","jobTitle":"Head of Engineering"}</script>
      <div class="card"><h3>Ben Ito</h3><p>Senior Software Engineer</p><a href="https://www.linkedin.com/in/ben-ito">LinkedIn</a></div>
      <div class="card"><h3>Ana Gomez</h3><p>Head of Engineering</p></div></body></html>`;
    __setHttpTestDoubles({ fetch: fakeFetch({ 'https://acme.com/team': { body: html } }) });
    getAiProvider().enqueue({ people: [{ full_name: 'Ben Ito', designation: 'Senior Software Engineer' }] });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['team_page'] });
    const linked = res.body.contacts.linked;
    expect(linked.map((c) => c.full_name).sort()).toEqual(['Ana Gomez', 'Ben Ito']);
    const ben = linked.find((c) => c.full_name === 'Ben Ito');
    expect(ben.linkedin_url).toBe('https://www.linkedin.com/in/ben-ito');
    expect(ben.role_category).toBe('senior_engineer');
    expect(linked.find((c) => c.full_name === 'Ana Gomez').role_category).toBe('engineering_manager');
    expect(linked.find((c) => c.full_name === 'Ana Gomez').linkedin_url).toBeNull(); // not mis-attributed
  });

  it('github: verifies org by domain, skips nameless members, uses only public email', async () => {
    const job = await makeJob();
    const gh = 'https://api.github.com';
    __setHttpTestDoubles({
      fetch: fakeFetch({
        [`${gh}/search/users?q=${encodeURIComponent('Acme type:org')}&per_page=5`]: { body: { items: [{ login: 'acme-other' }, { login: 'acmehq' }] } },
        [`${gh}/orgs/acme-other`]: { body: { login: 'acme-other', blog: 'https://not-acme.io' } },
        [`${gh}/orgs/acmehq`]: { body: { login: 'acmehq', blog: 'acme.com' } },
        [`${gh}/orgs/acmehq/public_members?per_page=15`]: { body: [{ login: 'dev1' }, { login: 'dev2' }] },
        [`${gh}/users/dev1`]: { body: { login: 'dev1', name: 'Carla Diaz', bio: 'Backend engineer, Node.js', email: 'carla@acme.com', html_url: 'https://github.com/dev1' } },
        [`${gh}/users/dev2`]: { body: { login: 'dev2', name: null, html_url: 'https://github.com/dev2' } },
      }),
    });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['github'] });
    expect(res.body.results[0].notes.join(' ')).toMatch(/acmehq/);
    expect(res.body.contacts.linked).toHaveLength(1);
    // A GitHub profile is self-published: public, not verified (M7.1 trust correction).
    expect(res.body.contacts.linked[0]).toMatchObject({ full_name: 'Carla Diaz', email: 'carla@acme.com', email_status: 'public_unverified', github_username: 'dev1', verification_status: 'none' });
    const company = await api.get(`/api/companies/${job.company_id}`);
    expect(company.body.github_org).toBe('acmehq');
  });

  it('reports source errors without failing the whole run', async () => {
    const job = await makeJob({ company: { name: 'NoSite Co' }, job_url: 'https://x.com/1' });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['team_page', 'github'] });
    expect(res.status).toBe(200);
    expect(res.body.results.every((r) => r.status === 'ok' && r.found === 0)).toBe(true);
    expect(res.body.results[0].notes[0]).toMatch(/No company website/);
  });

  it('links, unlinks and lists other company contacts', async () => {
    const job = await makeJob();
    const { body: c } = await api.post('/api/contacts').send({ company_id: job.company_id, full_name: 'Dev Patel', designation: 'Software Engineer' });
    let res = await api.get(`/api/jobs/${job.id}/contacts`);
    expect(res.body.others.map((x) => x.id)).toContain(c.id);
    res = await api.post(`/api/jobs/${job.id}/contacts`).send({ contact_id: c.id });
    expect(res.body.linked.map((x) => x.id)).toContain(c.id);
    expect((await api.delete(`/api/jobs/${job.id}/contacts/${c.id}`)).status).toBe(204);
  });
});

describe('roles and ranking', () => {
  it('classifies designations', () => {
    expect(classifyRole('Senior Technical Recruiter')).toBe('recruiter');
    expect(classifyRole('Talent Acquisition Partner')).toBe('talent_acquisition');
    expect(classifyRole('Director of Engineering')).toBe('engineering_manager');
    expect(classifyRole('Staff Engineer')).toBe('tech_lead');
    expect(classifyRole('Sr. Software Engineer')).toBe('senior_engineer');
    expect(classifyRole('SDE')).toBe('engineer');
    expect(classifyRole('Marketing Lead')).toBe('other');
  });
  it('scores team/skill overlap higher', () => {
    const job = { title: 'Backend Engineer', department: 'Platform', required_skills: ['Node.js'] };
    const targeting = { teams: ['Platform'], departments: [], roles: [], locations: [], location_mode: 'any' };
    const a = jobRelevance({ contact: { designation: 'Software Engineer, Platform', notes: 'Node.js' }, job, targeting });
    const b = jobRelevance({ contact: { designation: 'Software Engineer, Mobile' }, job, targeting });
    expect(a.score).toBeGreaterThan(b.score);
    expect(a.reason).toMatch(/Platform/);
  });
});
