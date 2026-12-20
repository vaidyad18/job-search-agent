/**
 * Rate limit on the manual discovery endpoints (POST /api/job-discovery/run, /sources/:id/run, /sources/:id/retry).
 * Its own file: the default app below keeps its limiter state for the whole file.
 */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { api } from './helpers.js';
import { TEST_AUTH, signIn } from './authHelpers.js';
import { getDb } from '../src/db/connection.js';
import { createApp, DISCOVERY_RUN_LIMIT } from '../src/app.js';
import { __setHttpTestDoubles } from '../src/utils/http.js';
import { createJobDiscoveryService } from '../src/services/jobDiscovery/jobDiscoveryService.js';
import { createTaskRegistry } from '../src/tasks/registry.js';
import { createTaskRunner } from '../src/tasks/runner.js';
import { registerJobDiscoveryTasks } from '../src/tasks/handlers/jobDiscovery.js';

const LOCAL = 'http://localhost:5173';
const json = (b) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
const raw = (app) => ({
  post: (url) => request(app).post(url).set('X-Requested-With', 'job-agent'),
  get: (url) => request(app).get(url).set('X-Requested-With', 'job-agent'),
});
const discoverTasks = async () => getDb()('tasks').where({ type: 'discover_jobs' }).whereNot({ dedupe_key: 'recurring:discover_jobs' });
const addSource = (client, board = 'acme') => client.post('/api/job-discovery/sources').send({ platform: 'greenhouse', board, company_name: board });

describe('discovery run rate limit', () => {
  it('the default app allows the configured manual runs, then refuses with 429 RATE_LIMITED', async () => {
    expect(DISCOVERY_RUN_LIMIT).toEqual({ perMinute: 15, perHour: 120 });
    const { body: s } = await addSource(api);
    for (let i = 0; i < DISCOVERY_RUN_LIMIT.perMinute; i++) {
      const r = await api.post(i % 2 ? '/api/job-discovery/run' : `/api/job-discovery/sources/${s.id}/run`);
      expect(r.status, `request ${i + 1}`).toBe(202);
    }
    const over = await api.post('/api/job-discovery/run');
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('RATE_LIMITED');
    expect(over.headers['retry-after']).toBeDefined();
    // Deduplication still applies underneath: at most one pending task per scope (all sources / this source).
    expect((await discoverTasks()).length).toBe(2);
  });

  it('counts run, per-source run and retry together; leaves other discovery endpoints alone', async () => {
    const app = createApp({ discoveryRunLimit: { perMinute: 3, perHour: 100 } });
    const c = raw(app);
    const { body: s } = await addSource(c);
    expect((await c.post('/api/job-discovery/run')).status).toBe(202);
    expect((await c.post(`/api/job-discovery/sources/${s.id}/run`)).status).toBe(202);
    const retry = await c.post(`/api/job-discovery/sources/${s.id}/retry`);
    expect(retry.status).not.toBe(429);
    for (const url of ['/api/job-discovery/run', `/api/job-discovery/sources/${s.id}/run`, `/api/job-discovery/sources/${s.id}/retry`]) {
      const r = await c.post(url);
      expect(r.status, url).toBe(429);
      expect(r.body.error.code).toBe('RATE_LIMITED');
    }
    // Reading status, managing sources and preferences are not limited by it.
    expect((await c.get('/api/job-discovery/status')).status).toBe(200);
    expect((await c.get(`/api/job-discovery/sources/${s.id}/runs`)).status).toBe(200);
    expect((await addSource(c, 'globex')).status).toBe(201);
    expect((await c.post(`/api/job-discovery/sources/${s.id}/disable`)).status).toBe(200);
    // Refused requests queued nothing beyond the deduplicated tasks.
    expect((await discoverTasks()).length).toBeLessThanOrEqual(2);
  });

  it('has an hourly cap as well', async () => {
    const c = raw(createApp({ discoveryRunLimit: { perMinute: 100, perHour: 2 } }));
    await addSource(c);
    expect((await c.post('/api/job-discovery/run')).status).toBe(202);
    expect((await c.post('/api/job-discovery/run')).status).toBe(202);
    expect((await c.post('/api/job-discovery/run')).status).toBe(429);
  });

  it('sits after the CSRF check and sign-in: refused or unauthenticated requests do not use up the budget', async () => {
    const app = createApp({ auth: TEST_AUTH, clientOrigin: LOCAL, discoveryRunLimit: { perMinute: 2, perHour: 100 } });
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post('/api/job-discovery/run').set('Origin', LOCAL)).status).toBe(403); // no CSRF header
      expect((await request(app).post('/api/job-discovery/run').set('X-Requested-With', 'job-agent').set('Origin', LOCAL)).status).toBe(401); // not signed in
    }
    const s = await signIn(app, { origin: LOCAL, cookieName: 'jsa_session' });
    expect((await s.post('/api/job-discovery/sources').send({ platform: 'greenhouse', board: 'acme', company_name: 'Acme' })).status).toBe(201);
    expect((await s.post('/api/job-discovery/run')).status).toBe(202);
    expect((await s.post('/api/job-discovery/run')).status).toBe(202);
    expect((await s.post('/api/job-discovery/run')).status).toBe(429);
    // A signed-in write without the CSRF token is still refused by the session layer, not by the limiter.
    const noToken = await request(app).post('/api/job-discovery/run').set('Cookie', s.cookie).set('X-Requested-With', 'job-agent').set('Origin', LOCAL);
    expect(noToken.status).toBe(403);
  });

  it('a queued manual run still executes, and scheduled discovery through the runner is unaffected', async () => {
    __setHttpTestDoubles({ resolve: async () => ['93.184.216.34'], fetch: async () => json({ jobs: [], meta: { total: 0 } }) });
    const c = raw(createApp({ discoveryRunLimit: { perMinute: 1, perHour: 100 } }));
    await addSource(c);
    expect((await c.post('/api/job-discovery/run')).status).toBe(202);
    expect((await c.post('/api/job-discovery/run')).status).toBe(429);

    let clock = Date.now() + 60_000;
    const service = createJobDiscoveryService({ now: () => new Date(clock), pauseMs: 0 });
    const silent = { info() {}, warn() {}, error() {}, debug() {}, child() { return silent; } };
    const runner = createTaskRunner({ registry: registerJobDiscoveryTasks(createTaskRegistry(), { service }), now: () => new Date(clock), random: () => 0, logger: silent, workerId: 'rl' });
    const ran = [];
    for (let i = 0; i < 5; i++) {
      const r = await runner.runOnce();
      if (r.ran) ran.push(r);
    }
    const [manual] = await discoverTasks();
    expect(manual.status).toBe('succeeded');
    expect(ran.some((r) => r.outcome === 'succeeded')).toBe(true);

    // Scheduled runs go through the service/runner, never through the HTTP endpoints.
    await api.put('/api/job-discovery/preferences').send({ scheduled_enabled: true });
    clock += 13 * 3_600_000;
    const scheduled = await service.runTask({ trigger: 'scheduled' });
    expect(scheduled).toMatchObject({ trigger: 'scheduled', sources: 1, succeeded: 1 });
  });
});
