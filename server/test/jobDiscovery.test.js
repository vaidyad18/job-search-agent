import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { TEST_AUTH } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp } from '../src/app.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { parseBoard, listBoardJobs, normalizePosting } from '../src/services/jobDiscovery/boards.js';
import { matchJob, containsPhrase } from '../src/services/jobDiscovery/matching.js';
import { createJobDiscoveryService, MAX_NEW_JOBS_PER_RUN } from '../src/services/jobDiscovery/jobDiscoveryService.js';
import { discoveryPreferences } from '../src/services/jobDiscovery/preferences.js';
import { jobSourceRepository } from '../src/repositories/jobSourceRepository.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { registerJobDiscoveryTasks } from '../src/tasks/handlers/jobDiscovery.js';
import { taskRepository } from '../src/repositories/taskRepository.js';

// ---------------------------------------------------------------------------------------------------------------
// Fixtures: the shapes of the official public job-board APIs (trimmed). No network: every request is mocked.
// ---------------------------------------------------------------------------------------------------------------
const GH = {
  jobs: [
    {
      id: 4001,
      title: 'Senior Backend Engineer',
      absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/4001',
      location: { name: 'Bengaluru, India' },
      departments: [{ name: 'Engineering' }],
      content: '&lt;p&gt;Build APIs in Node.js. 5+ years of experience.&lt;/p&gt;',
      first_published: '2026-12-01T09:00:00-05:00',
      updated_at: '2026-12-15T10:00:00-05:00',
      company_name: 'Acme',
    },
    { id: 4002, title: 'Account Executive', absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/4002', location: { name: 'London' }, departments: [], content: '<p>Sales</p>', updated_at: '2026-12-15T10:00:00Z' },
  ],
};
const LEVER = [
  {
    id: '11111111-2222-3333-4444-555555555555',
    text: 'Backend Engineer',
    hostedUrl: 'https://jobs.lever.co/globex/11111111-2222-3333-4444-555555555555',
    applyUrl: 'https://jobs.lever.co/globex/11111111-2222-3333-4444-555555555555/apply',
    categories: { location: 'Remote - India', commitment: 'Full-time', team: 'Platform', department: 'Engineering' },
    workplaceType: 'remote',
    descriptionPlain: 'We use Go and Postgres.',
    lists: [{ text: 'Requirements', content: '<li>3+ years</li>' }],
    createdAt: 1764547200000,
  },
];
const ASHBY = {
  jobs: [
    {
      id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      title: 'Frontend Engineer',
      location: 'Pune',
      department: 'Engineering',
      team: 'Web',
      employmentType: 'FullTime',
      workplaceType: 'Hybrid',
      isRemote: false,
      isListed: true,
      descriptionPlain: 'React and TypeScript.',
      jobUrl: 'https://jobs.ashbyhq.com/initech/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      applyUrl: 'https://jobs.ashbyhq.com/initech/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/application',
      publishedAt: '2026-12-10T08:00:00.000+00:00',
    },
    { id: 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee', title: 'Hidden role', isListed: false, jobUrl: 'https://jobs.ashbyhq.com/initech/ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee' },
  ],
};

const URLS = {
  gh: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
  lever: 'https://api.lever.co/v0/postings/globex?mode=json',
  ashby: 'https://api.ashbyhq.com/posting-api/job-board/initech',
};

/** Fake transport: a map of exact URL → { status, body, headers } (anything else is a 404). Records calls. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push(String(url));
    const r = typeof routes === 'function' ? await routes(String(url), opts) : routes[String(url)];
    if (!r) return new Response('{"message":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } });
    if (r instanceof Response) return r;
    const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(body, { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers || {}) } });
  };
  fn.calls = calls;
  return fn;
}
const useBoards = (routes) => {
  const f = fakeFetch(routes);
  __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: f });
  return f;
};

let clock;
const svc = () => createJobDiscoveryService({ now: () => new Date(clock), pauseMs: 0 });
const addSource = (over = {}) => svc().addSource({ platform: 'greenhouse', board: 'acme', company_name: 'Acme', ...over });
const db = () => getDb();

beforeEach(() => {
  clock = new Date('2026-12-20T10:00:00.000Z').getTime();
  useBoards({ [URLS.gh]: { body: GH }, [URLS.lever]: { body: LEVER }, [URLS.ashby]: { body: ASHBY } });
});

// ---------------------------------------------------------------------------------------------------------------
describe('board identifiers and URLs (SSRF: approved platform hosts only)', () => {
  it('accepts identifiers and public board URLs for each platform', () => {
    expect(parseBoard('greenhouse', 'acme')).toEqual({ platform: 'greenhouse', board_token: 'acme', region: '' });
    expect(parseBoard('greenhouse', 'https://boards.greenhouse.io/acme')).toMatchObject({ board_token: 'acme' });
    expect(parseBoard('greenhouse', 'https://job-boards.greenhouse.io/acme/jobs/4001?gh_src=x')).toMatchObject({ board_token: 'acme' });
    expect(parseBoard('greenhouse', 'https://boards.greenhouse.io/embed/job_board?for=acme')).toMatchObject({ board_token: 'acme' });
    expect(parseBoard('greenhouse', 'boards-api.greenhouse.io/v1/boards/acme/jobs')).toMatchObject({ board_token: 'acme' });
    expect(parseBoard('lever', 'https://jobs.lever.co/globex')).toEqual({ platform: 'lever', board_token: 'globex', region: '' });
    expect(parseBoard('lever', 'https://jobs.eu.lever.co/globex/11111111-2222-3333-4444-555555555555')).toEqual({ platform: 'lever', board_token: 'globex', region: 'eu' });
    expect(parseBoard('ashby', 'https://jobs.ashbyhq.com/initech')).toEqual({ platform: 'ashby', board_token: 'initech', region: '' });
    expect(parseBoard('ashby', 'initech.io')).toMatchObject({ board_token: 'initech.io' }); // a valid identifier, not treated as a URL
  });

  it('rejects other hosts, look-alike hosts, private addresses, credentials, ports and odd schemes', () => {
    const bad = [
      ['greenhouse', 'https://evil.example.com/acme'],
      ['greenhouse', 'https://boards.greenhouse.io.evil.com/acme'],
      ['greenhouse', 'https://evilgreenhouse.io/acme'],
      ['greenhouse', 'http://127.0.0.1/acme'],
      ['greenhouse', 'http://169.254.169.254/latest/meta-data'],
      ['lever', 'https://user:pw@jobs.lever.co/globex'],
      ['lever', 'https://jobs.lever.co:8443/globex'],
      ['lever', 'https://jobs.ashbyhq.com/globex'], // right platform host matters
      ['ashby', 'javascript:alert(1)'],
      ['ashby', 'file:///etc/passwd'],
      ['ashby', 'https://jobs.ashbyhq.com/'],
      ['ashby', 'https://jobs.ashbyhq.com/%2e%2e'],
      ['greenhouse', '../admin'],
      ['greenhouse', 'acme corp'],
      ['greenhouse', ''],
      ['workday', 'acme'],
    ];
    for (const [p, input] of bad) expect(() => parseBoard(p, input), `${p} ${input}`).toThrow(expect.objectContaining({ status: 400, code: 'INVALID_BOARD' }));
  });

  it('builds request URLs only from the fixed API host, and refuses redirects to any other host', async () => {
    const f = useBoards({ [URLS.gh]: { status: 302, body: '', headers: { location: 'https://evil.example.com/steal' } } });
    await expect(listBoardJobs({ platform: 'greenhouse', board_token: 'acme', region: '' })).rejects.toMatchObject({ code: 'INVALID_URL' });
    expect(f.calls).toEqual([URLS.gh]); // the other host was never contacted
    const f2 = useBoards({ 'https://api.eu.lever.co/v0/postings/globex?mode=json': { body: LEVER } });
    expect(await listBoardJobs({ platform: 'lever', board_token: 'globex', region: 'eu' })).toHaveLength(1);
    expect(f2.calls).toEqual(['https://api.eu.lever.co/v0/postings/globex?mode=json']);
  });

  it('refuses an API host that resolves to a private address (DNS rebinding)', async () => {
    __setHttpTestDoubles({ resolve: async () => ['10.0.0.5'], fetch: fakeFetch({ [URLS.gh]: { body: GH } }) });
    await expect(listBoardJobs({ platform: 'greenhouse', board_token: 'acme', region: '' })).rejects.toMatchObject({ status: 400 });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('parsing the three platforms', () => {
  it('Greenhouse: fields, posting date from first_published (never updated_at), no invented employment type', async () => {
    const [a, b] = await listBoardJobs({ platform: 'greenhouse', board_token: 'acme', region: '' });
    const n = normalizePosting({ platform: 'greenhouse', board_token: 'acme' }, a);
    expect(n).toMatchObject({ source_type: 'greenhouse', ats_job_id: '4001', title: 'Senior Backend Engineer', company_name: 'Acme', location: 'Bengaluru, India', department: 'Engineering', job_url: 'https://job-boards.greenhouse.io/acme/jobs/4001', posted_at: '2026-12-01T14:00:00.000Z' });
    expect(n.description).toContain('Build APIs in Node.js');
    expect(n.employment_type).toBeUndefined();
    const m = normalizePosting({ platform: 'greenhouse', board_token: 'acme' }, b);
    expect(m.posted_at).toBeNull(); // only updated_at present → no posting date
    expect(m.department).toBeNull();
  });

  it('Lever: commitment, workplace type, createdAt as the posting date; the API has no company name', async () => {
    const [p] = await listBoardJobs({ platform: 'lever', board_token: 'globex', region: '' });
    const n = normalizePosting({ platform: 'lever', board_token: 'globex' }, p);
    expect(n).toMatchObject({ source_type: 'lever', ats_job_id: LEVER[0].id, title: 'Backend Engineer', location: 'Remote - India', department: 'Engineering / Platform', employment_type: 'full_time', workplace_type: 'remote', company_name: null, posted_at: '2025-12-01T00:00:00.000Z' });
    expect(n.description).toMatch(/Go and Postgres[\s\S]*Requirements/);
  });

  it('Ashby: employment type, hybrid, publishedAt; unlisted jobs are left out', async () => {
    const jobs = await listBoardJobs({ platform: 'ashby', board_token: 'initech', region: '' });
    expect(jobs.map((j) => j.title)).toEqual(['Frontend Engineer']);
    expect(normalizePosting({ platform: 'ashby', board_token: 'initech' }, jobs[0])).toMatchObject({ employment_type: 'full_time', workplace_type: 'hybrid', location: 'Pune', department: 'Engineering / Web', posted_at: '2026-12-10T08:00:00.000Z' });
  });

  it('unavailable boards, malformed responses and timeouts fail cleanly', async () => {
    const gh = { platform: 'greenhouse', board_token: 'acme', region: '' };
    useBoards({});
    expect(await listBoardJobs(gh)).toBeNull(); // 404: board does not exist
    useBoards({ [URLS.gh]: { status: 503, body: 'down' } });
    await expect(listBoardJobs(gh)).rejects.toMatchObject({ code: 'FETCH_FAILED', details: { status: 503 } });
    useBoards({ [URLS.gh]: { body: '<html>not json' } });
    await expect(listBoardJobs(gh)).rejects.toMatchObject({ status: 502, code: 'FETCH_FAILED', message: expect.stringMatching(/not valid JSON/) });
    useBoards({ [URLS.gh]: { body: { unexpected: true } } });
    await expect(listBoardJobs(gh)).rejects.toThrow(/no "jobs" list/);
    useBoards({ [URLS.lever]: { body: { ok: false } } });
    await expect(listBoardJobs({ platform: 'lever', board_token: 'globex', region: '' })).rejects.toThrow(/not a list/);
    useBoards(async (_url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason))));
    await expect(listBoardJobs(gh, { timeoutMs: 30 })).rejects.toMatchObject({ code: 'FETCH_FAILED', message: expect.stringMatching(/timed out/) });
    expect(normalizePosting({ platform: 'ashby', board_token: 'x' }, { title: 'no id' })).toBeNull();
    expect(normalizePosting({ platform: 'ashby', board_token: 'x' }, 'garbage')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('preference matching', () => {
  const job = { title: 'Senior Backend Engineer', description: 'Node.js and Postgres, 5+ years', location: 'Bengaluru, India', workplace_type: 'hybrid', employment_type: 'full_time' };

  it('explains every match and treats missing fields as unknown, not mismatches', () => {
    expect(matchJob(job, {})).toMatchObject({ matched: true, reasons: ['No discovery preferences set: every job is included'] });
    const m = matchJob(job, { keywords: ['backend'], locations: ['Bengaluru'], workplace_types: ['hybrid', 'remote'], employment_types: ['full_time'], experience_keywords: ['5+ years', 'staff'] });
    expect(m.matched).toBe(true);
    expect(m.reasons).toEqual(['Title matches “backend”', 'Location matches Bengaluru', 'Work mode matches Hybrid', 'Employment type matches Full-time', 'Mentions “5+ years”']);
    const sparse = matchJob({ title: 'Backend Engineer' }, { keywords: ['backend'], locations: ['Pune'], workplace_types: ['remote'], employment_types: ['full_time'] });
    expect(sparse).toMatchObject({ matched: true, unknown: ['location', 'work mode', 'employment type'] });
    expect(sparse.reasons.at(-1)).toBe('Not stated in the posting: location, work mode, employment type');
  });

  it('keeps mismatching jobs by default (lower score, mismatch listed); excludes them only for preferences marked required', () => {
    // Soft by default (M5): a mismatch lowers the score but never excludes the job.
    const soft = [
      [{ keywords: ['designer'] }, /is not related to your target roles/],
      [{ locations: ['Pune'] }, /^Location “Bengaluru, India” is not one of your locations$/],
      [{ workplace_types: ['remote'] }, /Hybrid work is not one of your work modes/],
      [{ employment_types: ['contract'] }, /Full-time is not one of your employment types/],
    ];
    for (const [prefs, why] of soft) {
      const m = matchJob(job, prefs);
      expect(m, JSON.stringify(prefs)).toMatchObject({ matched: true, mismatch: null });
      expect(m.match.mismatches.join('\n')).toMatch(why);
      expect(m.match.score).toBe(0);
    }
    // Strict, per preference and only when the user asks for it.
    expect(matchJob(job, { keywords: ['designer'], strict: { title: true } })).toMatchObject({ matched: false, mismatch: expect.stringMatching(/None of your titles/) });
    expect(matchJob(job, { locations: ['Pune'], strict: { location: true } })).toMatchObject({ matched: false, mismatch: 'Location “Bengaluru, India” is not one of your locations' });
    expect(matchJob(job, { workplace_types: ['remote'], strict: { work_mode: true } }).matched).toBe(false);
    expect(matchJob(job, { employment_types: ['contract'], strict: { employment: true } }).matched).toBe(false);
    // Strict on one preference does not make the others strict.
    expect(matchJob(job, { locations: ['Pune'], workplace_types: ['remote'], strict: { work_mode: false, location: false, title: true } }).matched).toBe(true);
    // Strict never excludes a job for a detail the posting does not state.
    expect(matchJob({ title: 'Backend Engineer' }, { locations: ['Pune'], strict: { location: true } }).matched).toBe(true);
    expect(matchJob(job, { keywords: ['postgres'] }).reasons[0]).toBe('Description mentions “postgres”');
    expect(matchJob(job, { experience_keywords: ['principal'] }).matched).toBe(true);
    expect(matchJob({ ...job, location: 'Remote - India', workplace_type: 'remote' }, { locations: ['Pune'], workplace_types: ['remote'] }).reasons[0]).toBe('Remote role (you accept remote work)');
  });

  it('matches whole words', () => {
    expect(containsPhrase('Google Ads Specialist', 'go')).toBe(false);
    expect(containsPhrase('Senior Go Developer', 'go')).toBe(true);
    expect(containsPhrase('C++ engineer', 'c++')).toBe(true);
    expect(containsPhrase('Node.js developer', 'node.js')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('discovery runs and Job Feed integration', () => {
  it('adds matching postings to the New tab without applications, with discovery metadata', async () => {
    const s = await addSource();
    const r = await svc().runSource(s.id);
    expect(r).toMatchObject({ status: 'succeeded', jobs_seen: 2, jobs_new: 2, jobs_skipped: 0 });
    const jobs = await db()('jobs').orderBy('id');
    expect(jobs.map((j) => [j.title, j.feed_status, j.source_type, j.ats_job_id])).toEqual([
      ['Senior Backend Engineer', 'new', 'greenhouse', '4001'],
      ['Account Executive', 'new', 'greenhouse', '4002'],
    ]);
    expect(await db()('applications').count({ n: '*' }).first()).toEqual({ n: 0 });
    const feed = await api.get('/api/job-feed?view=new');
    const item = feed.body.items.find((i) => i.title === 'Senior Backend Engineer');
    expect(item.company_name).toBe('Acme');
    expect(item.discovery).toMatchObject({ platform: 'greenhouse', platform_label: 'Greenhouse', source_company: 'Acme', board_url: 'https://job-boards.greenhouse.io/acme', posted_at: '2026-12-01T14:00:00.000Z', last_seen_at: '2026-12-20T10:00:00.000Z', match_reasons: ['No discovery preferences set: every job is included'] });
    const src = await jobSourceRepository.findById(s.id);
    expect(src).toMatchObject({ last_success_at: '2026-12-20T10:00:00.000Z', last_error: null, consecutive_failures: 0, last_job_count: 2 });
    // Discovery never contacts anyone.
    for (const t of ['outreach_messages', 'sent_emails', 'followups']) {
      const has = await db().schema.hasTable(t);
      if (has) expect(Number((await db()(t).count({ n: '*' }).first()).n)).toBe(0);
    }
  });

  it('is idempotent: a repeat run creates nothing and only refreshes last seen', async () => {
    const s = await addSource();
    await svc().runSource(s.id);
    clock += 3_600_000;
    const r = await svc().runSource(s.id, { trigger: 'scheduled' });
    expect(r).toMatchObject({ jobs_new: 0, jobs_unchanged: 2, jobs_updated: 0 });
    expect(Number((await db()('jobs').count({ n: '*' }).first()).n)).toBe(2);
    const p = await db()('job_source_postings').where({ external_id: '4001' }).first();
    expect(p).toMatchObject({ first_seen_at: '2026-12-20T10:00:00.000Z', last_seen_at: '2026-12-20T11:00:00.000Z' });
  });

  it('never changes saved, dismissed or tracked jobs, and never overwrites details with empty data', async () => {
    // The user already has these jobs: one tracked (added by hand, same URL), one saved, one dismissed.
    const tracked = await api.post('/api/jobs').send({ company: { name: 'Acme' }, title: 'Senior Backend Engineer (my title)', job_url: 'https://job-boards.greenhouse.io/acme/jobs/4001', location: 'Bangalore (hybrid)' });
    expect(tracked.status).toBe(201);
    const s = await addSource();
    await svc().runSource(s.id);
    const ae = await db()('jobs').where({ ats_job_id: '4002' }).first();
    await api.post(`/api/job-feed/${ae.id}/dismiss`);

    // The board changes: one posting loses its location, the other gains a department.
    useBoards({ [URLS.gh]: { body: { jobs: [{ ...GH.jobs[0], location: null, content: '' }, { ...GH.jobs[1], departments: [{ name: 'Sales' }] }] } } });
    clock += 86_400_000;
    const r = await svc().runSource(s.id);
    expect(r).toMatchObject({ jobs_new: 0, jobs_updated: 2 });

    const t = await db()('jobs').where({ id: tracked.body.id }).first();
    expect(t).toMatchObject({ title: 'Senior Backend Engineer (my title)', location: 'Bangalore (hybrid)', feed_status: 'saved', job_url: 'https://job-boards.greenhouse.io/acme/jobs/4001' });
    expect(t.description).toContain('Build APIs'); // the empty description from the board did not replace it
    expect(await db()('applications').where({ job_id: tracked.body.id }).first()).toBeTruthy();
    const d = await db()('jobs').where({ id: ae.id }).first();
    expect(d).toMatchObject({ feed_status: 'dismissed', department: 'Sales' }); // empty field filled, state kept
    expect(Number((await db()('jobs').count({ n: '*' }).first()).n)).toBe(2);
  });

  it('keeps non-matching postings by default (scored lower), and stores the match reasons', async () => {
    await discoveryPreferences.update({ keywords: ['engineer'], locations: ['India'] });
    const s = await addSource();
    const r = await svc().runSource(s.id);
    expect(r).toMatchObject({ jobs_seen: 2, jobs_new: 2, jobs_skipped: 0 });
    const reasons = (await db()('job_source_postings').orderBy('id')).map((p) => JSON.parse(p.match_reasons));
    expect(reasons[0]).toEqual(['Title matches “engineer”', 'Location matches India']);
    const scores = (await api.get('/api/job-feed?sort=score')).body.items.map((i) => i.match.score);
    expect(scores[0]).toBeGreaterThan(scores[1]); // the mismatching posting is in the feed, ranked lower
  });

  it('skips postings that contradict a preference marked as required, and picks them up once it is relaxed', async () => {
    await discoveryPreferences.update({ keywords: ['engineer'], locations: ['India'], strict: { title: true, location: true } });
    const s = await addSource();
    const r = await svc().runSource(s.id);
    expect(r).toMatchObject({ jobs_seen: 2, jobs_new: 1, jobs_skipped: 1 });
    const p = await db()('job_source_postings').first();
    expect(JSON.parse(p.match_reasons)).toEqual(['Title matches “engineer”', 'Location matches India']);
    // Loosening the preferences picks the skipped posting up on the next run.
    await discoveryPreferences.update({ strict: { title: false, location: false } });
    expect(await svc().runSource(s.id)).toMatchObject({ jobs_new: 1, jobs_unchanged: 1 });
  });

  it('records failures on the source (unavailable board, malformed data) and recovers', async () => {
    const s = await addSource();
    useBoards({});
    const r1 = await svc().runSource(s.id);
    expect(r1).toMatchObject({ status: 'failed', error: expect.stringMatching(/was not found/) });
    useBoards({ [URLS.gh]: { body: 'nope' } });
    await svc().runSource(s.id);
    let src = await jobSourceRepository.findById(s.id);
    expect(src).toMatchObject({ consecutive_failures: 2, last_success_at: null, last_error: expect.stringMatching(/not valid JSON/) });
    const runs = await jobSourceRepository.runsForSource(s.id);
    expect(runs.map((x) => x.status)).toEqual(['failed', 'failed']);
    useBoards({ [URLS.gh]: { body: GH } });
    await svc().runSource(s.id, { trigger: 'retry' });
    src = await jobSourceRepository.findById(s.id);
    expect(src).toMatchObject({ consecutive_failures: 0, last_error: null });
  });

  it('skips postings without an id or title, and caps new jobs per run', async () => {
    const many = Array.from({ length: MAX_NEW_JOBS_PER_RUN + 5 }, (_, i) => ({ id: 9000 + i, title: `Role ${i}`, absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${9000 + i}` }));
    useBoards({ [URLS.gh]: { body: { jobs: [{ title: 'no id' }, { id: 1, title: '' }, ...many] } } });
    const s = await addSource();
    const r = await svc().runSource(s.id);
    expect(r).toMatchObject({ jobs_new: MAX_NEW_JOBS_PER_RUN, jobs_skipped: 7 });
    expect(await svc().runSource(s.id)).toMatchObject({ jobs_new: 5 }); // the rest come in on the next run
  });

  it('prevents overlapping runs of the same source, and recovers runs left "running" by a crash', async () => {
    const s = await addSource();
    // A live run held by a running task with a valid lease.
    const live = await taskRepository.insert({ type: 'discover_jobs', payload: {}, maxAttempts: 1, now: new Date(clock) });
    await db()('tasks').where({ id: live.task.id }).update({ status: 'running', lease_expires_at: new Date(clock + 60_000).toISOString() });
    await jobSourceRepository.startRun({ source_id: s.id, task_id: live.task.id, trigger: 'scheduled', now: new Date(clock).toISOString() });
    expect(await svc().runSource(s.id)).toEqual({ source_id: s.id, status: 'already_running' });
    // The worker died: the lease expired. The stale run is marked interrupted and the source runs.
    clock += 5 * 60_000;
    expect(await svc().runSource(s.id)).toMatchObject({ status: 'succeeded' });
    const runs = await jobSourceRepository.runsForSource(s.id);
    expect(runs.map((r) => r.status).sort()).toEqual(['interrupted', 'succeeded']);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('scheduled discovery through the background task runner', () => {
  const silent = { info() {}, warn() {}, error() {}, child() { return silent; } };
  function setup() {
    const registry = registerJobDiscoveryTasks(createTaskRegistry(), { service: svc() });
    const runner = createTaskRunner({ registry, now: () => new Date(clock), random: () => 0, logger: silent, workerId: 'w1' });
    return { runner };
  }

  it('is off by default: adding boards starts no recurring requests, but manual runs still work', async () => {
    const s = await addSource();
    const f = useBoards({ [URLS.gh]: { body: GH } });
    const { runner } = setup();
    expect((await discoveryPreferences.get()).scheduled_enabled).toBe(false);
    await runner.runOnce(); // schedules the hourly check
    for (let i = 0; i < 3; i++) {
      clock += 60 * 60_000;
      const tick = await runner.runOnce();
      expect((await taskRepository.findById(tick.taskId)).result).toEqual({ skipped: 'Scheduled discovery is turned off', sources: 0 });
    }
    expect(f.calls).toEqual([]); // no board was contacted
    expect(await jobSourceRepository.runsForSource(s.id)).toEqual([]);
    expect((await api.get('/api/job-discovery/status')).body).toMatchObject({ scheduled_enabled: false, next_check_at: null });

    // Manual discovery is independent of the schedule: queued through the API, run by the same runner.
    // (The API queues with the real clock; move the test clock past it. An overdue hourly check may run first: it skips.)
    const queued = await api.post(`/api/job-discovery/sources/${s.id}/run`);
    expect(queued.status).toBe(202);
    clock = Math.max(clock, Date.now()) + 60_000;
    const runUntil = async (taskId) => {
      for (let i = 0; i < 5; i++) {
        const r = await runner.runOnce();
        if (r.taskId === taskId) return r;
      }
      throw new Error(`task ${taskId} never ran`);
    };
    const manual = await runUntil(queued.body.task_id);
    expect(manual).toMatchObject({ ran: true, outcome: 'succeeded' });
    expect((await taskRepository.findById(manual.taskId)).result).toMatchObject({ trigger: 'manual', sources: 1, succeeded: 1, jobs_new: 2 });
    expect(f.calls).toEqual([URLS.gh]);
    const all = await api.post('/api/job-discovery/run'); // "run all" too
    expect(all.status).toBe(202);
    clock = Math.max(clock, Date.now()) + 60_000;
    expect((await runUntil(all.body.task_id)).outcome).toBe('succeeded');
    expect((await jobSourceRepository.runsForSource(s.id)).map((r) => r.trigger)).toEqual(['manual', 'manual']);
  });

  it('after opt-in, runs only enabled, due sources, one after another, and respects the interval and the switch', async () => {
    const a = await addSource();
    const b = await svc().addSource({ platform: 'lever', board: 'globex', company_name: 'Globex' });
    const off = await svc().addSource({ platform: 'ashby', board: 'initech', company_name: 'Initech', enabled: false });
    const optIn = await api.put('/api/job-discovery/preferences').send({ scheduled_enabled: true });
    expect(optIn.body.scheduled_enabled).toBe(true);
    const { runner } = setup();
    expect(await runner.runOnce()).toEqual({ ran: false }); // the recurring check is scheduled (first run after 2 min)
    expect((await api.get('/api/job-discovery/status')).body.next_check_at).toBe(new Date(clock + 2 * 60_000).toISOString());
    clock += 2 * 60_000;
    const first = await runner.runOnce();
    expect(first).toMatchObject({ ran: true, outcome: 'succeeded' });
    const t1 = await taskRepository.findById(first.taskId);
    expect(t1.result).toMatchObject({ trigger: 'scheduled', sources: 2, succeeded: 2, jobs_new: 3 });
    expect(await jobSourceRepository.runsForSource(off.id)).toEqual([]);

    // An hour later nothing is due (default interval 12 h): the task runs but checks no board.
    clock += 60 * 60_000;
    const f = useBoards({ [URLS.gh]: { body: GH }, [URLS.lever]: { body: LEVER } });
    const second = await runner.runOnce();
    expect((await taskRepository.findById(second.taskId)).result).toMatchObject({ sources: 0 });
    expect(f.calls).toEqual([]);

    // Turned off again: the hourly task does nothing at all.
    await discoveryPreferences.update({ scheduled_enabled: false });
    clock += 12 * 60 * 60_000;
    const third = await runner.runOnce();
    expect((await taskRepository.findById(third.taskId)).result).toMatchObject({ skipped: 'Scheduled discovery is turned off' });
    expect(f.calls).toEqual([]);
    expect((await jobSourceRepository.runsForSource(a.id)).length + (await jobSourceRepository.runsForSource(b.id)).length).toBe(2);
  });

  it('backs off a failing source and recovers after a restart without duplicating jobs', async () => {
    await discoveryPreferences.update({ scheduled_enabled: true });
    const s = await addSource();
    useBoards({ [URLS.gh]: { status: 500, body: 'oops' } });
    await svc().runTask({ trigger: 'scheduled' });
    await discoveryPreferences.update({ interval_hours: 6 });
    const src = await jobSourceRepository.findById(s.id);
    expect(svc().isDue(src, await discoveryPreferences.get(), new Date(clock + 6 * 3_600_000))).toBe(false); // 1 failure → 12 h
    expect(svc().isDue(src, await discoveryPreferences.get(), new Date(clock + 12 * 3_600_000))).toBe(true);
    // "Restart": a brand-new service and runner over the same database.
    useBoards({ [URLS.gh]: { body: GH } });
    clock += 12 * 3_600_000;
    await svc().runTask({ trigger: 'scheduled' });
    await svc().runTask({ source_id: s.id, trigger: 'manual' });
    expect(Number((await db()('jobs').count({ n: '*' }).first()).n)).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('API', () => {
  it('manages sources with validation and consistent errors', async () => {
    const created = await api.post('/api/job-discovery/sources').send({ platform: 'greenhouse', board: 'https://boards.greenhouse.io/acme', company_name: 'Acme' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ platform: 'greenhouse', board_token: 'acme', company_name: 'Acme', enabled: true, board_url: 'https://job-boards.greenhouse.io/acme' });
    const id = created.body.id;

    const dup = await api.post('/api/job-discovery/sources').send({ platform: 'greenhouse', board: 'ACME', company_name: 'Acme again' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'DUPLICATE_SOURCE', details: { source_id: id } });

    const ssrf = await api.post('/api/job-discovery/sources').send({ platform: 'lever', board: 'http://169.254.169.254/latest', company_name: 'X' });
    expect(ssrf.status).toBe(400);
    expect(ssrf.body.error.code).toBe('INVALID_BOARD');

    const invalid = await api.post('/api/job-discovery/sources').send({ platform: 'workday', board: 'x', company_name: '' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    expect((await api.post('/api/job-discovery/sources').send({ platform: 'lever', board: 'x', company_name: 'X', api_url: 'https://evil' })).status).toBe(400); // strict

    expect((await api.post(`/api/job-discovery/sources/${id}/disable`)).body.enabled).toBe(false);
    expect((await api.post(`/api/job-discovery/sources/${id}/enable`)).body.enabled).toBe(true);
    const renamed = await api.patch(`/api/job-discovery/sources/${id}`).send({ company_name: 'Acme Inc' });
    expect(renamed.body.company_name).toBe('Acme Inc');
    expect((await api.patch(`/api/job-discovery/sources/${id}`).send({})).status).toBe(400);
    const list = await api.get('/api/job-discovery/sources');
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id, jobs_total: 0, latest_run: null });
    expect((await api.get('/api/job-discovery/sources/999')).status).toBe(404);
    expect((await api.delete(`/api/job-discovery/sources/${id}`)).status).toBe(204);
    expect((await api.get('/api/job-discovery/sources')).body.items).toEqual([]);
  });

  it('deleting a source keeps the jobs it found', async () => {
    const s = await addSource();
    await svc().runSource(s.id);
    await api.delete(`/api/job-discovery/sources/${s.id}`);
    expect(Number((await db()('jobs').count({ n: '*' }).first()).n)).toBe(2);
    expect(Number((await db()('job_source_postings').count({ n: '*' }).first()).n)).toBe(0);
  });

  it('queues manual runs on the task runner (deduplicated), refuses disabled sources, and retries only failures', async () => {
    expect((await api.post('/api/job-discovery/run')).body.error.code).toBe('NO_ACTIVE_SOURCES');
    const s = await addSource();
    const run = await api.post(`/api/job-discovery/sources/${s.id}/run`);
    expect(run.status).toBe(202);
    expect(run.body).toMatchObject({ status: 'pending', deduplicated: false });
    expect((await api.post(`/api/job-discovery/sources/${s.id}/run`)).body).toMatchObject({ task_id: run.body.task_id, deduplicated: true });
    const task = await taskRepository.findById(run.body.task_id);
    expect(task).toMatchObject({ type: 'discover_jobs', payload: { source_id: s.id, trigger: 'manual' } });
    expect((await api.post('/api/job-discovery/run')).status).toBe(202);
    expect((await api.post('/api/tasks').send({ type: 'discover_jobs' })).body.error.code).toBe('TASK_TYPE_NOT_MANUAL');

    const retryEarly = await api.post(`/api/job-discovery/sources/${s.id}/retry`);
    expect(retryEarly.status).toBe(409);
    expect(retryEarly.body.error.code).toBe('NOT_RETRYABLE');
    useBoards({});
    await svc().runSource(s.id);
    await db()('tasks').update({ status: 'succeeded' }); // the queued runs finished
    expect((await api.post(`/api/job-discovery/sources/${s.id}/retry`)).body).toMatchObject({ status: 'pending' });

    await api.post(`/api/job-discovery/sources/${s.id}/disable`);
    expect((await api.post(`/api/job-discovery/sources/${s.id}/run`)).body.error.code).toBe('SOURCE_DISABLED');

    const runs = await api.get(`/api/job-discovery/sources/${s.id}/runs?limit=5`);
    expect(runs.body.items[0]).toMatchObject({ status: 'failed', trigger: 'manual', error: expect.stringMatching(/not found/) });
    expect((await api.get(`/api/job-discovery/sources/${s.id}/runs?limit=0`)).status).toBe(400);
  });

  it('reads and updates preferences with validation, without leaking into /api/settings', async () => {
    expect((await api.get('/api/job-discovery/preferences')).body).toEqual({ keywords: [], locations: [], workplace_types: [], employment_types: [], experience_keywords: [], scheduled_enabled: false, interval_hours: 12, preferred_skills: [], avoid_skills: [], experience_min: null, experience_max: null, min_score: 0, weights: { title: 35, skills: 25, location: 15, work_mode: 10, employment: 5, experience: 10 }, strict: { title: false, location: false, work_mode: false, employment: false } });
    const put = await api.put('/api/job-discovery/preferences').send({ keywords: ['Backend', 'backend', 'SRE'], workplace_types: ['remote'], interval_hours: 24, scheduled_enabled: false });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ keywords: ['backend', 'SRE'], workplace_types: ['remote'], interval_hours: 24, scheduled_enabled: false, locations: [] });
    for (const bad of [{ interval_hours: 5 }, { workplace_types: ['office'] }, { keywords: [''] }, { keywords: 'x' }, { other: 1 }, { strict: { skills: true } }, { strict: { title: 'yes' } }]) {
      const r = await api.put('/api/job-discovery/preferences').send(bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.error.code).toBe('VALIDATION_ERROR');
    }
    const settings = await api.get('/api/settings');
    expect(settings.body).not.toHaveProperty('job_discovery');
  });

  it('reports a compact status', async () => {
    expect((await api.get('/api/job-discovery/status')).body).toMatchObject({ sources: 0, active_sources: 0, health: 'no_sources', scheduled_enabled: false, next_check_at: null });
    const s = await addSource();
    await svc().addSource({ platform: 'lever', board: 'globex', company_name: 'Globex' });
    await svc().runSource(s.id);
    const st = (await api.get('/api/job-discovery/status')).body;
    expect(st).toMatchObject({ sources: 2, active_sources: 2, failed_sources: 0, total_discovered: 2, new_recently: 2, recent_days: 7, health: 'ok', runner_running: false, last_run: { status: 'succeeded', company_name: 'Acme' } });
  });

  it('requires the CSRF header and, when enabled, a signed-in session', async () => {
    const noCsrf = await api.raw().post('/api/job-discovery/sources').send({ platform: 'greenhouse', board: 'acme', company_name: 'Acme' });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error.code).toBe('CSRF_REJECTED');
    expect((await api.raw().put('/api/job-discovery/preferences').send({})).status).toBe(403);
    const protectedApp = createApp({ auth: TEST_AUTH, clientOrigin: 'http://localhost:5173' });
    for (const p of ['/api/job-discovery/status', '/api/job-discovery/sources', '/api/job-discovery/preferences']) expect((await request(protectedApp).get(p)).status).toBe(401);
    expect((await request(protectedApp).post('/api/job-discovery/run').set('X-Requested-With', 'job-agent').set('Origin', 'http://localhost:5173')).status).toBe(401);
  });
});

describe('migration', () => {
  it('is reversible and leaves the jobs table and its data alone', async () => {
    const s = await addSource();
    await svc().runSource(s.id);
    await db().migrate.down(); // M8.3 (reply tracking)
    await db().migrate.down(); // M8.2 (follow-up due_at)
    await db().migrate.down(); // M8.1 (outreach timeline indexes)
    await db().migrate.down(); // M7.5 (contact scoring)
    await db().migrate.down(); // M7.4 (people targeting)
    await db().migrate.down(); // M7.3 (provider usage)
    await db().migrate.down(); // M7.2 (people runs)
    await db().migrate.down(); // M7.1 (contact evidence)
    await db().migrate.down(); // M5 (job_matches)
    await db().migrate.down(); // M4
    for (const t of ['job_sources', 'job_source_runs', 'job_source_postings']) expect(await db().schema.hasTable(t)).toBe(false);
    expect(Number((await db()('jobs').count({ n: '*' }).first()).n)).toBe(2);
    await db().migrate.latest();
    expect(await db().schema.hasTable('job_source_postings')).toBe(true);
  });
});
