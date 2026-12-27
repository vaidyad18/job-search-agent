/**
 * M7.4 — company and team targeting: the job_people_targets table, deterministic extraction (teams, departments,
 * locations, work mode, seniority, roles) with evidence, suggested vs edited values, location modes, the targeting
 * API (validation, auth, CSRF, rate limit, isolation between jobs), query generation, run snapshots, and the M7.3
 * budget/consent safeguards during targeted discovery.
 *
 * Every search provider here is a fake: no live call is made.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp, TARGETING_EDIT_LIMIT } from '../src/app.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { __setSearchConfigured, __setSearchProvider } from '../src/integrations/search/index.js';
import { getAiProvider } from '../src/ai/index.js';
import { extractTargeting, suggestLocationMode, locationMatchesAny, splitLocations, cleanTeamName } from '../src/services/discovery/targeting/extract.js';
import { linkedinTargetedQueries, placeTerm } from '../src/services/discovery/targeting/queries.js';
import { buildQueries } from '../src/services/discovery/sources/linkedinSearch.js';
import { buildEmailQueries } from '../src/services/discovery/sources/emailSearch.js';
import { excludedByRole, outsideTargetLocation } from '../src/services/discovery/runCore.js';
import { createPeopleRunService } from '../src/services/discovery/peopleRunService.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { registerPeopleDiscoveryTasks } from '../src/tasks/handlers/peopleDiscovery.js';
import { withHistory } from './profileHelpers.js';

const db = () => getDb();
const LOCAL = 'http://localhost:5173';
const app = createApp({ discoveryRunLimit: { perMinute: 10_000, perHour: 100_000 }, targetingLimit: { perMinute: 10_000, perHour: 100_000 } });
const api = {
  get: (url) => request(app).get(url),
  post: (url) => request(app).post(url).set('X-Requested-With', 'job-agent'),
  put: (url) => request(app).put(url).set('X-Requested-With', 'job-agent'),
  patch: (url) => request(app).patch(url).set('X-Requested-With', 'job-agent'),
};
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } };
const li = (title, slug, snippet = '') => withHistory({ title, link: `https://www.linkedin.com/in/${slug}`, snippet });
const ACME = { name: 'Acme', domain: 'acme.com' };

const PAYMENTS_JD = `About the role
Join our Payments Platform team and help us build the rails that move money for 10M merchants.
You will report to the Engineering Manager, Payments Platform.
The team is based in Bengaluru and works closely with our Data Engineering group.
This is a hybrid role: 3 days a week in the office.`;

/** Fake network: serper answers through `serp(q)`, tavily through `tavily(q)`; every call is recorded. */
function fakeNet({ serp = () => [], tavily = () => [] } = {}) {
  const calls = { serper: [], tavily: [], hunter: [], tomba: [], other: [] };
  const fn = async (url, opts = {}) => {
    if (url === 'https://google.serper.dev/search') {
      const { q } = JSON.parse(opts.body);
      calls.serper.push(q);
      return json({ organic: serp(q) });
    }
    if (url === 'https://api.tavily.com/search') {
      const { query } = JSON.parse(opts.body);
      calls.tavily.push(query);
      return json({ results: tavily(query) });
    }
    if (url.includes('hunter.io')) return (calls.hunter.push(url), json({ data: {} }));
    if (url.includes('tomba.io')) return (calls.tomba.push(url), json({ data: {} }));
    calls.other.push(url);
    if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response('nf', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

async function makeJob(over = {}) {
  const res = await api.post('/api/jobs').send({ title: 'Senior Backend Engineer', job_category: 'backend', description: PAYMENTS_JD, location: 'Bengaluru, India', company: { name: 'Acme', website: 'https://acme.com' }, job_url: `https://acme.com/jobs/${Math.random().toString(36).slice(2)}`, ...over });
  expect(res.status).toBe(201);
  return res.body;
}
const targeting = (jobId) => api.get(`/api/jobs/${jobId}/people/targeting`);
const putTargeting = (jobId, body) => api.put(`/api/jobs/${jobId}/people/targeting`).send(body);

beforeEach(() => {
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: fakeNet() });
  getAiProvider().configured = false;
});
afterEach(() => {
  __setSearchConfigured(null);
  __setSearchProvider(null);
});

describe('migration', () => {
  it('adds job_people_targets (one row per job, valid location modes, deleted with the job) and the run snapshot column; reversible', async () => {
    const job = await makeJob();
    const t = new Date().toISOString();
    await db()('job_people_targets').insert({ job_id: job.id, created_at: t, updated_at: t });
    await expect(db()('job_people_targets').insert({ job_id: job.id, created_at: t, updated_at: t })).rejects.toThrow(/UNIQUE/);
    await expect(db()('job_people_targets').where({ job_id: job.id }).update({ location_mode: 'nearby' })).rejects.toThrow(/CHECK/);
    await expect(db()('job_people_targets').where({ job_id: job.id }).update({ suggested_location_mode: 'strict' })).rejects.toThrow(/CHECK/);
    await db()('job_people_targets').where({ job_id: job.id }).update({ location_mode: null }); // "not edited" is allowed
    expect((await db().raw('pragma table_info(people_search_runs)')).map((c) => c.name)).toContain('targeting_snapshot');
    expect((await request(app).delete(`/api/jobs/${job.id}`).set('X-Requested-With', 'job-agent')).status).toBe(204);
    expect(await db()('job_people_targets').where({ job_id: job.id })).toEqual([]);

    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down();
    expect(await db().schema.hasTable('job_people_targets')).toBe(false);
    expect((await db().raw('pragma table_info(people_search_runs)')).map((c) => c.name)).not.toContain('targeting_snapshot');
    expect(await db().schema.hasTable('provider_usage')).toBe(true); // M7.3 untouched
    await db().migrate.latest();
  });
});

describe('deterministic extraction', () => {
  it('finds the team, the stated reporting line, the job and team location, work mode and seniority, with exact evidence', () => {
    const job = { title: 'Senior Backend Engineer', job_category: 'backend', description: PAYMENTS_JD, location: 'Bengaluru, India' };
    const t = extractTargeting(job, ACME);
    expect(t.teams.map((x) => x.name)).toEqual(['Payments Platform']); // "works closely with our Data Engineering group" is not the role's team
    expect(t.teams[0]).toMatchObject({ explicit: true, source: 'job_description', evidence: { source: 'job_description', explicit: true } });
    expect(PAYMENTS_JD).toContain(t.teams[0].evidence.text); // the exact sentence, not a paraphrase
    expect(t.roles[0]).toMatchObject({ name: 'Engineering Manager', explicit: true });
    expect(PAYMENTS_JD).toContain(t.roles[0].evidence.text);
    expect(t.roles.slice(1).every((r) => r.explicit === false)).toBe(true); // defaults are marked as inferred
    expect(t.locations).toEqual([expect.objectContaining({ name: 'Bengaluru, India', kind: 'job', source: 'job_location' })]); // the team's "Bengaluru" is the same place
    expect(t.work_mode).toMatchObject({ value: 'hybrid', source: 'job_description', explicit: true });
    expect(PAYMENTS_JD).toContain(t.work_mode.text);
    expect(t.seniority).toMatchObject({ value: 'senior', source: 'job_title' });
    expect(t.departments).toEqual([expect.objectContaining({ name: 'Engineering', explicit: false, source: 'job_title' })]);
    expect(t.location_mode).toBe('filter');
    expect(t.notes.join(' ')).toMatch(/"Engineering" is inferred from the job title/);
  });

  it('reads departments and teams from labels, the structured department field and several phrasings', () => {
    const jd = 'Team: Developer Experience\nAs part of our Backend Infrastructure org you will build pipelines.\nThe Risk Platform team is hiring. Our talented, fast-growing Growth squad owns onboarding.\nDepartment: Data Engineering';
    const t = extractTargeting({ title: 'Software Engineer', description: jd, department: 'Engineering > Payments' }, ACME);
    expect(t.teams.map((x) => x.name)).toEqual(['Developer Experience', 'Risk Platform', 'Growth']);
    expect(t.departments.map((x) => [x.name, x.source])).toEqual([['Backend Infrastructure', 'job_description'], ['Data Engineering', 'job_description'], ['Engineering', 'job_department']]);
    for (const x of [...t.teams, ...t.departments.filter((d) => d.source === 'job_description')]) expect(jd).toContain(x.evidence.text);
    expect(t.notes.join(' ')).toMatch(/3 teams are mentioned; check which one/);
  });

  it('does not invent teams from generic phrases, the company itself, or collaboration', () => {
    const jd = 'Join the Acme team! We are hiring great engineers to join our amazing team. You will work with the Marketing team.';
    const t = extractTargeting({ title: 'Staff Engineer', description: jd }, ACME);
    expect(t.teams).toEqual([]);
    expect(t.notes).toContain('No team is named in the job description.');
    expect(cleanTeamName('our talented, Payments', 'Acme')).toBe('Payments');
    expect(cleanTeamName('Acme Payments', 'Acme')).toBe('Payments');
    expect(cleanTeamName('Acme', 'Acme')).toBeNull();
    expect(cleanTeamName('amazing', 'Acme')).toBeNull();
    expect(cleanTeamName('team where you will', 'Acme')).toBeNull();
  });

  it('handles missing information gracefully: no description, no location, no work mode', () => {
    const t = extractTargeting({ title: 'Backend Engineer', job_category: 'backend' }, ACME);
    expect(t).toMatchObject({ teams: [], locations: [], work_mode: null, location_mode: 'any' });
    expect(t.roles.map((r) => r.name)).toEqual(['Engineering Manager', 'Tech Lead', 'Senior Backend Engineer']);
    expect(t.notes).toEqual(expect.arrayContaining(['No job description saved: suggestions come from the title and structured fields only.', 'No location is stated.', 'No work mode is stated.']));
    expect(extractTargeting({ title: '' }, null).departments).toEqual([]); // nothing to infer from
  });

  it('notes conflicting work modes and keeps the most flexible one', () => {
    const t = extractTargeting({ title: 'Engineer', description: 'This is a hybrid role. The position is remote for exceptional candidates. This role is remote.' }, ACME);
    expect(t.work_mode.value).toBe('remote');
    expect(t.notes.join(' ')).toMatch(/more than one work mode/);
  });

  it('uses structured job fields as explicit evidence', () => {
    const t = extractTargeting({ title: 'Engineer', workplace_type: 'onsite', seniority_level: 'staff', location: 'Austin, TX' }, ACME);
    expect(t.work_mode).toMatchObject({ value: 'onsite', source: 'job_workplace_type', text: 'workplace type: onsite' });
    expect(t.seniority).toMatchObject({ value: 'staff', source: 'job_seniority' });
    expect(t.location_mode).toBe('filter');
  });
});

describe('locations and location modes', () => {
  it('remote and multi-country roles use location as a signal, never a filter', () => {
    const remote = extractTargeting({ title: 'Engineer', location: 'Remote - US; Toronto, Canada', workplace_type: 'remote' }, ACME);
    expect(remote.locations.map((l) => [l.name, l.kind])).toEqual([['Remote - US', 'remote'], ['Toronto, Canada', 'job']]);
    expect(remote.location_mode).toBe('signal');
    const multi = extractTargeting({ title: 'Engineer', location: 'London, UK / Berlin, Germany' }, ACME);
    expect(multi.location_mode).toBe('signal');
    expect(extractTargeting({ title: 'Engineer', description: 'We are fully remote. Remote (EMEA) applicants welcome.' }, ACME)).toMatchObject({ location_mode: 'signal', locations: [expect.objectContaining({ name: 'Remote (EMEA)', kind: 'remote' })] });
    expect(suggestLocationMode([], null).mode).toBe('any');
    expect(suggestLocationMode([{ name: 'Pune, India', kind: 'job' }], { value: 'onsite' }).mode).toBe('filter');
  });

  it('a team located elsewhere than the job makes the role multi-location (signal)', () => {
    const t = extractTargeting({ title: 'Engineer', location: 'Pune, India', description: 'Our London-based engineering team ships daily.' }, ACME);
    expect(t.locations.map((l) => [l.name, l.kind])).toEqual([['Pune, India', 'job'], ['London', 'team']]);
    expect(t.location_mode).toBe('signal');
  });

  it('splits location fields and matches stated locations with aliases; unknown locations always match', () => {
    expect(splitLocations('Bengaluru, India; London, UK | Remote or New York, NY')).toEqual(['Bengaluru, India', 'London, UK', 'Remote', 'New York, NY']);
    const targets = [{ name: 'Bengaluru, India', kind: 'job' }, { name: 'Remote (US)', kind: 'remote' }];
    expect(locationMatchesAny('Bangalore, Karnataka', targets)).toBe(true);
    expect(locationMatchesAny('London, UK', targets)).toBe(false);
    expect(locationMatchesAny(null, targets)).toBe(true);
    expect(locationMatchesAny('London', [{ name: 'Remote', kind: 'remote' }])).toBe(true); // remote targets filter nothing
  });

  it('filter mode skips only people whose stated location is elsewhere; signal and any never exclude', () => {
    const t = { location_mode: 'filter', locations: [{ name: 'Bengaluru, India', kind: 'job' }] };
    expect(outsideTargetLocation({ location: 'London' }, t)).toBe(true);
    expect(outsideTargetLocation({ location: 'Bangalore' }, t)).toBe(false);
    expect(outsideTargetLocation({ location: null }, t)).toBe(false);
    expect(outsideTargetLocation({ location: 'London' }, { ...t, location_mode: 'signal' })).toBe(false);
    expect(outsideTargetLocation({ location: 'London' }, { ...t, location_mode: 'any' })).toBe(false);
    expect(outsideTargetLocation({ location: 'London' }, null)).toBe(false);
  });
});

describe('targeting API', () => {
  it('returns suggestions and your edits separately, with the effective targeting and where each part came from', async () => {
    const job = await makeJob();
    const res = await targeting(job.id);
    expect(res.status).toBe(200);
    expect(res.body.suggested.teams[0]).toMatchObject({ name: 'Payments Platform', explicit: true, evidence: { source: 'job_description' } });
    expect(res.body.edits).toEqual({ teams: null, departments: null, roles: null, locations: null, location_mode: null, include: { recruiters: null, hr_generalists: null, executives: null }, updated_at: null });
    expect(res.body.effective).toMatchObject({ teams: ['Payments Platform'], location_mode: 'filter', locations: [{ name: 'Bengaluru, India', kind: 'job' }], include: { recruiters: true, hr_generalists: false, executives: false } });
    expect(res.body.origin).toMatchObject({ teams: 'suggested', location_mode: 'suggested', include_recruiters: 'default' });
    expect(await db()('job_people_targets').where({ job_id: job.id })).toHaveLength(1);
    await targeting(job.id);
    expect(await db()('job_people_targets').where({ job_id: job.id })).toHaveLength(1); // still one row per job
  });

  it('edits win, survive suggestion refreshes when the job changes, and null returns a field to its suggestion', async () => {
    const job = await makeJob();
    const put = await putTargeting(job.id, { teams: ['Checkout', 'checkout', ' Risk  Platform '], locations: [], location_mode: 'signal', include: { recruiters: false } });
    expect(put.status).toBe(200);
    expect(put.body.edits).toMatchObject({ teams: ['Checkout', 'Risk Platform'], locations: [], location_mode: 'signal', include: { recruiters: false, hr_generalists: null } });
    expect(put.body.effective).toMatchObject({ teams: ['Checkout', 'Risk Platform'], locations: [], location_mode: 'signal', include: { recruiters: false } });
    expect(put.body.suggested.teams[0].name).toBe('Payments Platform'); // the suggestion is still there, unchanged

    // The job's description changes → suggestions refresh, your edits stay.
    await api.post(`/api/jobs/${job.id}/description`).send({ description: 'Join our Ledger team in Hyderabad. The team is based in Hyderabad, India.' });
    const after = (await targeting(job.id)).body;
    expect(after.suggested.teams.map((t) => t.name)).toEqual(['Ledger']);
    expect(after.effective.teams).toEqual(['Checkout', 'Risk Platform']);
    expect(after.effective.location_mode).toBe('signal');
    expect(after.origin.teams).toBe('edited');

    const reset = (await putTargeting(job.id, { teams: null, location_mode: null })).body;
    expect(reset.effective.teams).toEqual(['Ledger']);
    expect(reset.origin).toMatchObject({ teams: 'suggested', location_mode: 'suggested', locations: 'edited' });
  });

  it('you can remove a suggested location (and a remote target never becomes a place filter)', async () => {
    const job = await makeJob({ location: 'Bengaluru, India; Pune, India' });
    expect((await targeting(job.id)).body.effective.locations.map((l) => l.name)).toEqual(['Bengaluru, India', 'Pune, India']);
    const r = (await putTargeting(job.id, { locations: ['Pune, India', 'Remote (India)'] })).body;
    expect(r.effective.locations).toEqual([{ name: 'Pune, India', kind: 'custom' }, { name: 'Remote (India)', kind: 'remote' }]);
  });

  it('rejects invalid modes, malformed arrays, unknown fields and empty updates (400), and unknown jobs (404)', async () => {
    const job = await makeJob();
    const bad = [
      { location_mode: 'nearby' },
      { teams: 'Payments' },
      { teams: [{ name: 'Payments' }] },
      { teams: ['"Payments" OR site:evil.com'] },
      { roles: ['Engineering\nManager'] },
      { roles: [''] },
      { locations: Array.from({ length: 11 }, (_, i) => `City${i}`) },
      { teams: ['x'.repeat(81)] },
      { include: { recruiters: 'yes' } },
      { include: { sales: true } },
      { suggested_teams: ['Hack'] },
      {},
    ];
    for (const body of bad) expect([JSON.stringify(body), (await putTargeting(job.id, body)).status]).toEqual([JSON.stringify(body), 400]);
    expect((await targeting(999_999)).status).toBe(404);
    expect((await putTargeting(999_999, { teams: ['A'] })).status).toBe(404);
    expect((await api.get('/api/jobs/abc/people/targeting')).status).toBe(400);
    expect(await db()('job_people_targets').where({ job_id: job.id })).toEqual([]); // the rejected requests saved nothing
  });

  it("one job's edits never affect another job", async () => {
    const a = await makeJob();
    const b = await makeJob({ description: 'Join our Search team.' });
    await putTargeting(a.id, { teams: ['Only A'], include: { executives: true } });
    const tb = (await targeting(b.id)).body;
    expect(tb.effective.teams).toEqual(['Search']);
    expect(tb.edits.teams).toBeNull();
    expect(tb.effective.include.executives).toBe(false);
  });

  it('needs sign-in; edits need the CSRF header; edits are rate limited', async () => {
    const authed = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL });
    const job = await makeJob();
    expect((await request(authed).get(`/api/jobs/${job.id}/people/targeting`)).status).toBe(401);
    expect((await request(authed).put(`/api/jobs/${job.id}/people/targeting`).set('Origin', LOCAL).send({ teams: ['X'] })).status).toBe(403);
    expect((await request(authed).put(`/api/jobs/${job.id}/people/targeting`).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({ teams: ['X'] })).status).toBe(401);
    const s = await signIn(authed, { origin: LOCAL, cookieName: 'jsa_session' });
    expect((await s.get(`/api/jobs/${job.id}/people/targeting`)).status).toBe(200);
    expect((await s.put(`/api/jobs/${job.id}/people/targeting`).send({ teams: ['Signed In'] })).status).toBe(200);
    // Signed in, without the CSRF token: refused.
    expect((await request(authed).put(`/api/jobs/${job.id}/people/targeting`).set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('Origin', LOCAL).send({ teams: ['No Token'] })).status).toBe(403);
    expect((await targeting(job.id)).body.effective.teams).toEqual(['Signed In']);

    expect(TARGETING_EDIT_LIMIT).toEqual({ perMinute: 30, perHour: 300 });
    const limited = createApp({ targetingLimit: { perMinute: 2, perHour: 100 } });
    const put = () => request(limited).put(`/api/jobs/${job.id}/people/targeting`).set('X-Requested-With', 'job-agent').send({ teams: ['L'] });
    expect((await put()).status).toBe(200);
    expect((await put()).status).toBe(200);
    const over = await put();
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('RATE_LIMITED');
    for (let i = 0; i < 4; i++) expect((await request(limited).get(`/api/jobs/${job.id}/people/targeting`)).status).toBe(200); // reads are not limited by it
  });
});

describe('query generation', () => {
  const base = { teams: ['Payments Platform'], departments: ['Engineering'], roles: ['Engineering Manager', 'Tech Lead', 'Senior Backend Engineer'], locations: [{ name: 'Bengaluru, India', kind: 'job' }], include: { recruiters: true, hr_generalists: false, executives: false } };

  it('filter mode: team-scoped role queries first, every query scoped to the place, recruiters included, no duplicates', () => {
    const qs = linkedinTargetedQueries(ACME, { ...base, location_mode: 'filter' });
    expect(qs).toEqual([
      'site:linkedin.com/in "Engineering Manager" "Acme" "Payments Platform" "Bengaluru"',
      'site:linkedin.com/in "Tech Lead" "Acme" "Payments Platform" "Bengaluru"',
      'site:linkedin.com/in "Senior Backend Engineer" "Acme" "Payments Platform" "Bengaluru"',
      'site:linkedin.com/in "Technical Recruiter" "Acme" "Bengaluru"',
      'site:linkedin.com/in "Engineering Manager" "Acme" "Bengaluru"',
      'site:linkedin.com/in "Tech Lead" "Acme" "Bengaluru"',
      'site:linkedin.com/in "Senior Backend Engineer" "Acme" "Bengaluru"',
    ]);
    expect(placeTerm({ location_mode: 'filter', locations: [{ name: 'Pune, India', kind: 'job' }, { name: 'Bengaluru', kind: 'team' }, { name: 'Remote', kind: 'remote' }] })).toBe('("Pune" OR "Bengaluru")');
  });

  it('signal mode adds place-scoped queries without scoping the rest; any mode uses no place', () => {
    const signal = linkedinTargetedQueries(ACME, { ...base, location_mode: 'signal' });
    expect(signal).toContain('site:linkedin.com/in "Engineering Manager" "Acme" "Payments Platform" "Bengaluru"');
    expect(signal).toContain('site:linkedin.com/in "Engineering Manager" "Acme"');
    expect(signal.filter((q) => q.includes('Bengaluru'))).toHaveLength(1);
    const any = linkedinTargetedQueries(ACME, { ...base, location_mode: 'any' });
    expect(any.some((q) => q.includes('Bengaluru'))).toBe(false);
    const remote = linkedinTargetedQueries(ACME, { ...base, location_mode: 'filter', locations: [{ name: 'Remote (US)', kind: 'remote' }] });
    expect(remote.some((q) => /remote/i.test(q))).toBe(false); // remote is never a query term
  });

  it('uses a specific department when no team is known, never plain "Engineering"; include toggles add or drop queries', () => {
    const dept = linkedinTargetedQueries(ACME, { ...base, teams: [], departments: ['Engineering', 'Data Platform'], location_mode: 'any' });
    expect(dept).toContain('site:linkedin.com/in "Engineering Manager" "Acme"');
    expect(dept.some((q) => q.includes('"Engineering"'))).toBe(false);
    const generic = linkedinTargetedQueries(ACME, { ...base, teams: [], departments: ['Data Platform'], location_mode: 'any' });
    expect(generic[0]).toBe('site:linkedin.com/in "Engineering Manager" "Acme" "Data Platform"');
    const noRecruiters = linkedinTargetedQueries(ACME, { ...base, location_mode: 'any', include: { recruiters: false, executives: true, hr_generalists: true } });
    expect(noRecruiters.some((q) => q.includes('Recruiter'))).toBe(false);
    expect(noRecruiters.slice(-2)).toEqual(['site:linkedin.com/in "CTO" "Acme"', 'site:linkedin.com/in "HR Business Partner" "Acme"']);
  });

  it('without targeting the original queries are unchanged; with it the original list fills the remaining allowance', () => {
    const job = { title: 'Senior Backend Engineer', job_category: 'backend', description: 'x', department: 'Payments' };
    const legacy = buildQueries(job, ACME, null);
    expect(legacy.slice(0, 4)).toEqual(['site:linkedin.com/in "Engineering Manager" "Acme"', 'site:linkedin.com/in "Hiring Manager" "Acme"', 'site:linkedin.com/in "Engineering Manager" "Acme" "Payments"', 'site:linkedin.com/in "Technical Lead" "Acme"']);
    expect(legacy).toHaveLength(15);
    const targeted = buildQueries(job, ACME, { ...base, location_mode: 'any' });
    expect(targeted[0]).toBe('site:linkedin.com/in "Engineering Manager" "Acme" "Payments Platform"');
    for (const q of legacy) expect(targeted).toContain(q); // nothing the original found is lost (allowance permitting)
    expect(new Set(targeted.map((q) => q.toLowerCase())).size).toBe(targeted.length);
    const filtered = buildQueries(job, ACME, { ...base, location_mode: 'filter' });
    expect(filtered.every((q) => q.includes('"Bengaluru"'))).toBe(true);
  });

  it('email search narrows one company-wide query by the team', () => {
    const qs = buildEmailQueries(ACME, 'acme.com', [], { ...base, location_mode: 'filter' });
    expect(qs[0]).toBe('"@acme.com" "Acme" "Payments Platform"');
    expect(qs.some((q) => q.includes('Bengaluru'))).toBe(false); // emails are matched by domain, not place
    expect(buildEmailQueries(ACME, 'acme.com', [], null)[0]).toBe('"@acme.com" "Acme" "engineering manager"');
  });

  it('role toggles: recruiters in and HR/executives out by default; your toggles and include_excluded override', () => {
    const t = { include: { recruiters: true, hr_generalists: false, executives: false } };
    expect(excludedByRole({ designation: 'Technical Recruiter' }, { targeting: t })).toBeNull();
    expect(excludedByRole({ designation: 'HR Business Partner' }, { targeting: t })).toBe('hr');
    expect(excludedByRole({ designation: 'CTO' }, { targeting: t })).toBe('executive');
    expect(excludedByRole({ designation: 'Account Executive' }, { targeting: { include: { recruiters: true, hr_generalists: true, executives: true } } })).toBe('sales_marketing');
    expect(excludedByRole({ designation: 'CTO' }, { targeting: { include: { executives: true } } })).toBeNull();
    expect(excludedByRole({ designation: 'Technical Recruiter' }, { targeting: { include: { recruiters: false } } })).toBe('recruiter');
    expect(excludedByRole({ designation: 'Recruiting team inbox', synthetic_name: true }, { targeting: { include: { recruiters: false } } })).toBeNull();
    expect(excludedByRole({ designation: 'CTO' }, { include_excluded: true, targeting: t })).toBeNull();
    expect(excludedByRole({ designation: 'CTO' }, {})).toBe('executive'); // no targeting: the original rule
  });
});

describe('runs use a targeting snapshot', () => {
  const SERP = (q) => {
    const out = [];
    if (q.includes('"Payments Platform"')) out.push(li('Priya Rao - Engineering Manager, Payments Platform - Acme | LinkedIn', 'priya-rao', 'Engineering Manager at Acme · Location: Bengaluru'));
    if (q.includes('"Checkout"')) out.push(li('Meera Shah - Engineering Manager, Checkout - Acme | LinkedIn', 'meera-shah', 'Engineering Manager at Acme · Location: Bengaluru'));
    if (q.includes('"Technical Recruiter"')) out.push(li('Tara Nair - Technical Recruiter - Acme | LinkedIn', 'tara-nair', 'Technical Recruiter at Acme · Location: Bengaluru'));
    if (q.includes('"Tech Lead"') || q.includes('"Technical Lead"')) out.push(li('Leo Park - Tech Lead - Acme | LinkedIn', 'leo-park', 'Tech Lead at Acme · Location: London'), li('Ana Gomez - Tech Lead - Acme | LinkedIn', 'ana-gomez', 'Tech Lead at Acme'));
    return out;
  };
  const runner = (now) => createTaskRunner({ registry: registerPeopleDiscoveryTasks(createTaskRegistry(), { service: createPeopleRunService({ now }) }), now, logger: silent, workerId: 't' });

  it('captures the effective targeting when the run is created; later edits only affect later runs', async () => {
    const net = fakeNet({ serp: SERP });
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob();
    const first = (await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['linkedin_search'] })).body.run;
    expect(first.targeting).toMatchObject({ version: 1, teams: ['Payments Platform'], location_mode: 'filter', include: { recruiters: true } });

    // Edited while the run is queued: the run keeps its snapshot.
    await putTargeting(job.id, { teams: ['Checkout'], include: { recruiters: false } });
    let clock = Date.now() + 60_000;
    expect(await runner(() => new Date(clock)).runOnce()).toMatchObject({ outcome: 'succeeded' });
    expect(net.calls.serper[0]).toBe('site:linkedin.com/in "Engineering Manager" "Acme" "Payments Platform" "Bengaluru"');
    expect(net.calls.serper.some((q) => q.includes('Checkout'))).toBe(false);
    const run1 = (await api.get(`/api/people-runs/${first.id}`)).body;
    expect(run1.targeting.teams).toEqual(['Payments Platform']);
    const names1 = (await api.get(`/api/jobs/${job.id}/contacts`)).body.linked.map((c) => c.full_name).sort();
    // Filter mode (Bengaluru): Leo (London) skipped, Ana (no stated location) kept; the recruiter included (D1).
    expect(names1).toEqual(['Ana Gomez', 'Priya Rao', 'Tara Nair']);
    expect(run1.source_progress[0].notes.join(' ')).toMatch(/1 person\(s\) skipped: their stated location is outside the target locations/);

    // The next run uses the edit.
    net.calls.serper.length = 0;
    const second = (await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['linkedin_search'] })).body.run;
    expect(second.targeting).toMatchObject({ teams: ['Checkout'], include: { recruiters: false }, origin: { teams: 'edited', include_recruiters: 'edited' } });
    clock += 60_000;
    await runner(() => new Date(clock)).runOnce();
    expect(net.calls.serper[0]).toBe('site:linkedin.com/in "Engineering Manager" "Acme" "Checkout" "Bengaluru"');
    expect(net.calls.serper.some((q) => q.includes('Recruiter'))).toBe(false);
  });

  it('a run created before M7.4 (no snapshot) uses the original queries and rules', async () => {
    const net = fakeNet({ serp: SERP });
    __setHttpTestDoubles({ fetch: net });
    const job = await makeJob({ department: 'Payments' });
    const run = (await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['linkedin_search'] })).body.run;
    await db()('people_search_runs').where({ id: run.id }).update({ targeting_snapshot: null });
    await runner(() => new Date(Date.now() + 60_000)).runOnce();
    expect(net.calls.serper[0]).toBe('site:linkedin.com/in "Engineering Manager" "Acme"');
    expect(net.calls.serper).toEqual(buildQueries(job, { name: 'Acme' }, null).slice(0, 14));
    // No location filter without a snapshot: Leo (London) is kept.
    expect((await api.get(`/api/jobs/${job.id}/contacts`)).body.linked.map((c) => c.full_name)).toContain('Leo Park');
  });

  it('the interactive endpoint takes a snapshot too and applies the same targeting', async () => {
    __setHttpTestDoubles({ fetch: fakeNet({ serp: SERP }) });
    const job = await makeJob();
    await putTargeting(job.id, { location_mode: 'signal' });
    const res = await api.post(`/api/jobs/${job.id}/discover`).send({ sources: ['linkedin_search'] });
    expect(res.status).toBe(200);
    expect(res.body.contacts.linked.map((c) => c.full_name)).toContain('Leo Park'); // signal: nobody excluded by location
    const run = (await api.get(`/api/people-runs/${res.body.run_id}`)).body;
    expect(run).toMatchObject({ trigger: 'interactive', targeting: { location_mode: 'signal', origin: { location_mode: 'edited' } } });
  });
});

describe('budget and consent safeguards', () => {
  it('targeted Tavily queries go through the shared budget meter; discovery continues with free sources when it runs out', async () => {
    __setSearchProvider('tavily');
    __setSearchConfigured(true);
    await api.patch('/api/settings').send({ provider_budgets: { tavily: 2 }, hunter_consent: true, tomba_consent: true, ai_contact_consent: true });
    const net = fakeNet({ tavily: () => [withHistory({ title: 'Priya Rao - Engineering Manager - Acme | LinkedIn', url: 'https://www.linkedin.com/in/priya-rao', content: 'Engineering Manager at Acme' })] });
    __setHttpTestDoubles({ fetch: net });
    getAiProvider().configured = true;
    const job = await makeJob();
    const run = (await api.post(`/api/jobs/${job.id}/people/runs`).send({ sources: ['job_posting', 'linkedin_search', 'email_search'] })).body.run;
    await runner2().runOnce();
    expect(net.calls.tavily).toHaveLength(2);
    expect(net.calls.tavily[0]).toBe('Engineering Manager at Acme (acme.com), Payments Platform, Bengaluru'); // site: goes to include_domains
    expect(net.calls.serper).toEqual([]); // no switch to another provider
    expect(net.calls.hunter).toEqual([]);
    expect(net.calls.tomba).toEqual([]);
    expect(getAiProvider().calls).toHaveLength(0); // no AI from background discovery, even with consent
    const usage = await db()('provider_usage').where({ provider: 'tavily' }).first();
    expect(usage).toMatchObject({ used: 2, reserved: 0 });
    const done = (await api.get(`/api/people-runs/${run.id}`)).body;
    expect(done.status).toBe('succeeded');
    expect(done.source_progress.find((s) => s.source === 'linkedin_search').notes.join(' ')).toMatch(/Search skipped: The monthly Tavily budget is used up/);
    expect(done.source_progress.find((s) => s.source === 'job_posting').status).toBe('ok');
  });
  const runner2 = () => createTaskRunner({ registry: registerPeopleDiscoveryTasks(createTaskRegistry(), { service: createPeopleRunService({ now: () => new Date(Date.now() + 60_000) }) }), now: () => new Date(Date.now() + 60_000), logger: silent, workerId: 't' });

  it('import graph: the background task reaches the targeting modules but no AI, email finder, Gmail, outreach or routes', () => {
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
    const seen = new Map();
    const queue = [[path.join(SRC, 'tasks/handlers/peopleDiscovery.js'), null]];
    while (queue.length) {
      const [file, parent] = queue.shift();
      if (seen.has(file)) continue;
      seen.set(file, parent);
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/(?:import|export)\s[^'"]*?from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) {
        const target = path.resolve(path.dirname(file), m[1] || m[2]);
        if (fs.existsSync(target)) queue.push([target, file]);
      }
    }
    const files = [...seen.keys()].map((f) => path.relative(SRC, f));
    expect(files).toEqual(expect.arrayContaining([path.join('services', 'discovery', 'targeting', 'targetingService.js'), path.join('services', 'discovery', 'targeting', 'extract.js'), path.join('services', 'discovery', 'targeting', 'queries.js')]));
    const forbidden = files.filter((f) => /services[\\/](gmail|outreach|followups|campaigns)[\\/]|integrations[\\/](google\.js$|emailProviders[\\/])|(^|[\\/])ai[\\/]|discovery[\\/](aiPeople|discoveryService)\.js$|contactEmailService\.js$|routes[\\/]/.test(f));
    expect(forbidden).toEqual([]);
  });
});
