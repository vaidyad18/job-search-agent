import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api } from './helpers.js';
import { getDb } from '../src/db/connection.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { createJobDiscoveryService } from '../src/services/jobDiscovery/jobDiscoveryService.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { registerJobDiscoveryTasks } from '../src/tasks/handlers/jobDiscovery.js';
import { registerMaintenanceTasks } from '../src/tasks/handlers/maintenance.js';
import { taskRepository } from '../src/repositories/taskRepository.js';

/**
 * M6 end-to-end validation: the complete job-search journey across layers (HTTP API → services → SQLite → background
 * runner → feed, My Jobs and Dashboard), with the job boards replaced by fixtures shaped like the official public
 * Greenhouse and Lever job-board API responses. No network, no real board, a fresh in-memory database per test.
 */
const db = () => getDb();
let clock;

// A description long enough for cross-source duplicate detection (≥ 40 words).
const JD_BACKEND =
  '<p>Acme is hiring a Backend Engineer in Bengaluru. You will design, build and operate the payment services behind our platform using Node.js, ' +
  'PostgreSQL and Kafka on AWS. You will own APIs end to end, from design reviews to on-call, mentor engineers, improve reliability and observability, ' +
  'and help us scale to millions of transactions a day. 3+ years of experience building backend systems is required.</p>';
const JD_FRONTEND_TEXT =
  'Acme is hiring a Frontend Engineer in Pune to build the merchant dashboard with React and TypeScript. You will work with designers and backend ' +
  'engineers, own features from design to release, care about accessibility and performance, write tests, review code, and help us grow a small, ' +
  'friendly web team that ships every day.';

const GH = (b) => `https://boards-api.greenhouse.io/v1/boards/${b}`;
const GH_LIST = (b) => `${GH(b)}/jobs?content=true`;
const LEVER_LIST = (c) => `https://api.lever.co/v0/postings/${c}?mode=json`;
const ghJob = (id, title, location, content, extra = {}) => ({
  id,
  title,
  absolute_url: `https://job-boards.greenhouse.io/acme/jobs/${id}`,
  location: { name: location },
  content: content.replace(/</g, '&lt;').replace(/>/g, '&gt;'), // the Job Board API returns HTML entity-encoded
  updated_at: '2026-12-18T09:00:00-05:00',
  first_published: '2026-12-15T09:00:00-05:00',
  departments: [{ name: 'Engineering' }],
  ...extra,
});
const BOARD = {
  jobs: [
    ghJob(101, 'Backend Engineer', 'Bengaluru, India', JD_BACKEND),
    ghJob(102, 'Frontend Engineer', 'Pune, India', `<p>${JD_FRONTEND_TEXT}</p>`),
    ghJob(103, 'Account Executive', 'Mumbai, India', '<p>Sell our product to enterprises across India.</p>'),
  ],
};
const LEVER_BOARD = [
  // The same Frontend opening, cross-posted on a Lever board: must merge into job 102, not create a second job.
  { id: '00000000-0000-0000-0000-000000000201', text: 'Frontend Engineer', hostedUrl: 'https://jobs.lever.co/acme-eng/00000000-0000-0000-0000-000000000201', categories: { location: 'Pune, India', commitment: 'Full-time' }, descriptionPlain: JD_FRONTEND_TEXT, workplaceType: 'onsite', createdAt: 1765900000000 },
];

/** Board fixtures by URL; every request is recorded. */
function boards(routes) {
  const calls = [];
  __setHttpTestDoubles({
    resolve: async () => ['93.184.216.34'],
    fetch: async (url) => {
      calls.push(String(url));
      const body = routes[String(url)];
      if (body === undefined) return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    },
  });
  return calls;
}

const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } };
function startRunner() {
  const service = createJobDiscoveryService({ now: () => new Date(clock), pauseMs: 0 });
  const registry = registerMaintenanceTasks(registerJobDiscoveryTasks(createTaskRegistry(), { service }));
  const runner = createTaskRunner({ registry, now: () => new Date(clock), random: () => 0, logger: silent, workerId: 'e2e' });
  /** Run queued work until the given task has run (the API queues with the real clock: move the test clock past it). */
  const runUntil = async (taskId) => {
    clock = Math.max(clock, Date.now()) + 60_000;
    for (let i = 0; i < 8; i++) {
      const r = await runner.runOnce();
      if (r.taskId === taskId) return r;
    }
    throw new Error(`task ${taskId} never ran`);
  };
  return { runner, runUntil };
}

beforeEach(() => {
  clock = new Date('2026-12-21T10:00:00.000Z').getTime();
});

describe('complete job-search journey (API → runner → feed → My Jobs → Dashboard)', () => {
  it('manual add from a URL, review and correction, discovery, scoring, search, feed states, tracking, and duplicates', async () => {
    const calls = boards({ [`${GH('acme')}/jobs/101?content=true`]: BOARD.jobs[0], [GH('acme')]: { name: 'Acme Corp' }, [GH_LIST('acme')]: BOARD, [LEVER_LIST('acme-eng')]: LEVER_BOARD });

    // Preferences first, so every job below is scored.
    const prefs = await api.put('/api/job-discovery/preferences').send({ keywords: ['Backend Developer'], preferred_skills: ['Node.js', 'PostgreSQL'], locations: ['Bengaluru'], workplace_types: ['hybrid', 'remote'] });
    expect(prefs.status).toBe(200);

    // 1–2. Add a job manually using its URL; the official Greenhouse API is used, and the details come back for review.
    const extracted = await api.post('/api/jobs/extract').send({ url: 'https://job-boards.greenhouse.io/acme/jobs/101' });
    expect(extracted.status).toBe(200);
    const draft = extracted.body.draft;
    expect(draft).toMatchObject({ title: 'Backend Engineer', company: { name: 'Acme Corp' }, location: 'Bengaluru, India', source_type: 'greenhouse', ats_job_id: '101' });
    expect(draft.field_meta.title).toMatchObject({ status: 'explicit', source: 'greenhouse' }); // provenance for review
    expect(draft.description).toContain('Node.js');
    expect(draft.workplace_type ?? null).toBeNull(); // the posting does not state it: nothing is invented
    expect(extracted.body.existing_job_id).toBeNull();

    // 3–4. Correct what is missing, add it to the feed, and save it.
    const { company, ...fields } = draft;
    const keep = ['title', 'description', 'location', 'job_url', 'application_url', 'source_type', 'ats_job_id', 'department', 'required_skills', 'nice_to_have_skills', 'tech_stack', 'experience_min', 'experience_max', 'experience_text', 'employment_type', 'workplace_type'];
    const input = Object.fromEntries(Object.entries(fields).filter(([k, v]) => keep.includes(k) && v != null));
    const added = await api.post('/api/job-feed').send({ ...input, workplace_type: 'hybrid', employment_type: 'full_time', company });
    expect(added.status).toBe(201);
    const manualId = added.body.id;
    expect((await api.post(`/api/job-feed/${manualId}/save`)).body.feed_status).toBe('saved');
    // Adding the same URL again is refused, pointing at the saved job.
    const again = await api.post('/api/job-feed').send({ ...input, company });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'DUPLICATE_JOB', details: { job_id: manualId, feed_status: 'saved', tracked: false } });

    // 5. Discover automatically through the background runner (manual run; scheduled discovery stays off).
    const gh = await api.post('/api/job-discovery/sources').send({ platform: 'greenhouse', board: 'https://boards.greenhouse.io/acme', company_name: 'Acme' });
    expect(gh.status).toBe(201);
    const lever = await api.post('/api/job-discovery/sources').send({ platform: 'lever', board: 'acme-eng', company_name: 'Acme' });
    expect(lever.status).toBe(201);
    const { runUntil } = startRunner();
    const queued = await api.post('/api/job-discovery/run');
    expect(queued.status).toBe(202);
    const ran = await runUntil(queued.body.task_id);
    expect(ran).toMatchObject({ ran: true, outcome: 'succeeded' });
    expect((await taskRepository.findById(ran.taskId)).result).toMatchObject({ trigger: 'manual', sources: 2, succeeded: 2 });

    // 6. New jobs are in the feed; the manually saved job was linked (same Greenhouse posting), not duplicated, and
    //    kept its state; the Lever cross-post merged into the Greenhouse job.
    const feed = (await api.get('/api/job-feed?view=active&sort=score')).body;
    const byTitle = Object.fromEntries(feed.items.map((j) => [j.title, j]));
    expect(feed.total).toBe(3);
    expect(Object.keys(byTitle).sort()).toEqual(['Account Executive', 'Backend Engineer', 'Frontend Engineer']);
    expect(byTitle['Backend Engineer']).toMatchObject({ id: manualId, feed_status: 'saved', tracked: false });
    expect(Number((await db()('jobs').count({ n: '*' }).first()).n)).toBe(3);
    const frontend = byTitle['Frontend Engineer'];
    expect(frontend.discovery.found_on.map((f) => [f.platform, f.link_reason])).toEqual([
      ['greenhouse', 'created'],
      ['lever', 'similar'],
    ]);
    expect(byTitle['Backend Engineer'].discovery.found_on.map((f) => f.link_reason)).toEqual(['posting_id']);

    // 7. Relevance scores and explanations: the related title and stated details, nothing invented.
    const backend = byTitle['Backend Engineer'].match;
    expect(backend.score).toBeGreaterThanOrEqual(90);
    expect(backend.reasons).toEqual(expect.arrayContaining(['Title matches “Backend Developer”', 'Skills match Node.js and PostgreSQL', 'Location matches Bengaluru', 'Work mode matches Hybrid']));
    expect(feed.items[0].title).toBe('Backend Engineer'); // highest score first
    expect(feed.items.map((j) => j.match.score)).toEqual([...feed.items.map((j) => j.match.score)].sort((x, y) => y - x));
    // Frontend (sibling role, every stated detail differs) scores 0; nothing about it is guessed.
    expect(byTitle['Frontend Engineer'].match).toMatchObject({ score: 0, gaps: [] });
    const sales = byTitle['Account Executive'].match;
    expect(sales.score).toBeLessThan(backend.score);
    expect(sales.mismatches).toEqual(expect.arrayContaining(['“Account Executive” is not related to your target roles']));
    const explained = await api.get(`/api/job-feed/${frontend.id}/match`);
    expect(explained.body.match.components.map((c) => c.key)).toEqual(['title', 'skills', 'location', 'work_mode']);

    // 8. Search and filters.
    const search = async (q) => (await api.get(`/api/job-feed?${q}`)).body.items.map((j) => j.title);
    expect(await search('search=frontend')).toEqual(['Frontend Engineer']);
    expect(await search('location=Mumbai')).toEqual(['Account Executive']);
    expect(await search('workplace_type=hybrid')).toEqual(['Backend Engineer']);
    expect(await search('sort=score&min_score=60')).toEqual(['Backend Engineer']);
    expect(await search('view=new&sort=oldest')).toHaveLength(2);

    // 9–10. Save, dismiss and restore.
    expect((await api.post(`/api/job-feed/${frontend.id}/save`)).body.feed_status).toBe('saved');
    const salesId = byTitle['Account Executive'].id;
    expect((await api.post(`/api/job-feed/${salesId}/dismiss`)).body.feed_status).toBe('dismissed');
    expect(await search('view=active')).not.toContain('Account Executive');
    expect(await search('view=dismissed')).toEqual(['Account Executive']);
    expect((await api.post(`/api/job-feed/${salesId}/restore`)).body.feed_status).toBe('new');
    expect((await api.post(`/api/job-feed/${salesId}/dismiss`)).status).toBe(200);

    // A second discovery run changes nothing: no duplicates, and saved / dismissed states are kept.
    const second = await api.post('/api/job-discovery/run');
    expect((await runUntil(second.body.task_id)).outcome).toBe('succeeded');
    const states = Object.fromEntries((await db()('jobs').select('title', 'feed_status')).map((j) => [j.title, j.feed_status]));
    expect(states).toEqual({ 'Backend Engineer': 'saved', 'Frontend Engineer': 'saved', 'Account Executive': 'dismissed' });
    expect(Number((await db()('job_source_postings').count({ n: '*' }).first()).n)).toBe(4);

    // 11. Track a job.
    const tracked = await api.post(`/api/job-feed/${manualId}/track`);
    expect(tracked.status).toBe(200);
    expect(tracked.body).toMatchObject({ id: manualId, application_status: 'saved' });
    expect((await api.post(`/api/job-feed/${manualId}/dismiss`)).body.error.code).toBe('JOB_TRACKED'); // managed in the tracker now

    // 12. My Jobs (tracked jobs only) and the Dashboard show it; untracked feed jobs stay out of both.
    const myJobs = (await api.get('/api/jobs?tracked=true')).body;
    const list = Array.isArray(myJobs) ? myJobs : myJobs.items;
    expect(list.map((j) => j.id)).toEqual([manualId]);
    const applications = (await api.get('/api/applications')).body;
    expect((Array.isArray(applications) ? applications : applications.items).map((a) => a.job_id)).toEqual([manualId]);
    const summary = (await api.get('/api/dashboard/summary')).body;
    expect(summary.stats).toMatchObject({ jobs: 1, applications: 1 }); // untracked feed jobs are not counted

    // Tracked state survives another discovery run.
    const third = await api.post('/api/job-discovery/run');
    expect((await runUntil(third.body.task_id)).outcome).toBe('succeeded');
    expect((await api.get(`/api/jobs/${manualId}`)).body).toMatchObject({ application_status: 'saved', feed_status: 'saved' });

    // Only the official board APIs were contacted (and the single Greenhouse job for the manual add).
    expect(new Set(calls.map((u) => new URL(u).hostname))).toEqual(new Set(['boards-api.greenhouse.io', 'api.lever.co']));
  });

  it('a job tracked through "Add job" and later found by discovery stays tracked, with no duplicate', async () => {
    boards({ [GH_LIST('acme')]: BOARD });
    const { body: job } = await api.post('/api/jobs').send({ title: 'Backend Engineer', company: { name: 'Acme' }, job_url: 'https://job-boards.greenhouse.io/acme/jobs/101?gh_src=linkedin' });
    expect(job.application_id).not.toBeNull();
    await api.post('/api/job-discovery/sources').send({ platform: 'greenhouse', board: 'acme', company_name: 'Acme' });
    const { runUntil } = startRunner();
    const queued = await api.post('/api/job-discovery/run');
    expect((await runUntil(queued.body.task_id)).outcome).toBe('succeeded');
    expect(Number((await db()('jobs').where({ title: 'Backend Engineer' }).count({ n: '*' }).first()).n)).toBe(1);
    const after = (await api.get(`/api/jobs/${job.id}`)).body;
    expect(after).toMatchObject({ application_id: job.application_id, feed_status: 'saved' });
    expect(after.description).toContain('payment services'); // empty fields filled from the board, nothing overwritten
    expect(after.title).toBe('Backend Engineer');
  });

  it('a failing board, a timeout and a malformed response are recorded per source; the other boards still run', async () => {
    __setHttpTestDoubles({
      resolve: async () => ['93.184.216.34'],
      fetch: async (url) => {
        if (String(url).includes('/boards/acme/')) return new Response(JSON.stringify(BOARD), { headers: { 'content-type': 'application/json' } });
        if (String(url).includes('api.lever.co')) throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
        return new Response('<html>maintenance</html>', { headers: { 'content-type': 'text/html' } });
      },
    });
    for (const [platform, board] of [['greenhouse', 'acme'], ['lever', 'acme-eng'], ['ashby', 'acme']]) {
      expect((await api.post('/api/job-discovery/sources').send({ platform, board, company_name: 'Acme' })).status).toBe(201);
    }
    const { runUntil } = startRunner();
    const queued = await api.post('/api/job-discovery/run');
    const ran = await runUntil(queued.body.task_id);
    expect((await taskRepository.findById(ran.taskId)).result).toMatchObject({ sources: 3, succeeded: 1, failed: 2 });
    const sources = (await api.get('/api/job-discovery/sources')).body;
    const list = Array.isArray(sources) ? sources : sources.items;
    const byPlatform = Object.fromEntries(list.map((s) => [s.platform, s]));
    expect(byPlatform.greenhouse).toMatchObject({ consecutive_failures: 0 });
    expect(byPlatform.lever.last_error).toMatch(/timed out/);
    expect(byPlatform.ashby.last_error).toMatch(/not valid JSON/);
    expect((await api.get('/api/job-feed')).body.total).toBe(3);
  });
});

describe('background work can never send email', () => {
  it('no task handler, the runner or the task registry can reach the Gmail, send or outreach modules (import graph)', () => {
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
    const roots = ['tasks/index.js', 'tasks/runner.js', 'tasks/registry.js', ...fs.readdirSync(path.join(SRC, 'tasks/handlers')).map((f) => `tasks/handlers/${f}`)].map((p) => path.join(SRC, p));
    const seen = new Map();
    const queue = roots.map((r) => [r, null]);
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
    expect(seen.size).toBeGreaterThan(20); // the walk really followed imports
    const forbidden = [...seen.keys()].filter((f) => /services[\\/](gmail|outreach|followups|campaigns)[\\/]|integrations[\\/]google\.js$/.test(f));
    const chain = (f) => {
      const out = [];
      for (let c = f; c; c = seen.get(c)) out.unshift(path.relative(SRC, c));
      return out.join(' → ');
    };
    expect(forbidden.map(chain)).toEqual([]);
  });
});
