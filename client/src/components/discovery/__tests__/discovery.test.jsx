import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';

const calls = [];
let nextResponse = null;
vi.mock('../../../api/client.js', () => ({
  http: {
    get: vi.fn((url, cfg) => (calls.push(['get', url, cfg?.params]), nextResponse ?? Promise.resolve({ data: { items: [] } }))),
    post: vi.fn((url, body) => (calls.push(['post', url, body]), nextResponse ?? Promise.resolve({ data: { id: 1 } }))),
    put: vi.fn((url, body) => (calls.push(['put', url, body]), nextResponse ?? Promise.resolve({ data: {} }))),
    patch: vi.fn((url, body) => (calls.push(['patch', url, body]), nextResponse ?? Promise.resolve({ data: {} }))),
    delete: vi.fn((url) => (calls.push(['delete', url]), Promise.resolve({ data: null }))),
  },
  unwrap: (p) => p.then((r) => r.data),
}));

const { jobDiscoveryApi } = await import('../../../api/jobDiscovery.js');
const lib = await import('../../../lib/jobDiscovery.js');
const { default: SourceList } = await import('../SourceList.jsx');
const { default: SourceForm } = await import('../SourceForm.jsx');
const { default: DiscoveryOverview } = await import('../DiscoveryOverview.jsx');
const { DiscoveryStripView } = await import('../DiscoveryStrip.jsx');
const { RunList } = await import('../SourceHistory.jsx');
const { default: DiscoveryPreferencesCard } = await import('../DiscoveryPreferencesCard.jsx');
const { default: JobDiscoveryPage } = await import('../../../pages/JobDiscoveryPage.jsx');
const { default: JobCard } = await import('../../feed/JobCard.jsx');
const { ToastProvider } = await import('../../../context/ToastContext.jsx');

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});
beforeEach(() => {
  calls.length = 0;
  nextResponse = null;
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const render = (el, path = '/feed/discovery') => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}><ToastProvider>{el}</ToastProvider></MemoryRouter>);

function clickables(el, out = []) {
  if (el == null || typeof el !== 'object') return out;
  if (Array.isArray(el)) return el.forEach((c) => clickables(c, out)), out;
  const p = el.props || {};
  const label = (function str(c) {
    if (c == null || typeof c === 'boolean') return '';
    if (typeof c === 'string' || typeof c === 'number') return String(c);
    if (Array.isArray(c)) return c.map(str).join('');
    return str(c.props?.children);
  })(p.children);
  if (typeof p.onClick === 'function') out.push({ label: label.trim(), onClick: p.onClick, props: p });
  clickables(p.children, out);
  return out;
}

const source = (over = {}) => ({
  id: 3, platform: 'greenhouse', platform_label: 'Greenhouse', board_token: 'acme', region: '', board_url: 'https://job-boards.greenhouse.io/acme', company_name: 'Acme',
  enabled: true, last_run_at: '2026-12-20T10:00:00.000Z', last_success_at: '2026-12-20T10:00:05.000Z', last_error: null, last_error_at: null, consecutive_failures: 0, jobs_total: 4,
  latest_run: { id: 9, status: 'succeeded', jobs_seen: 10, jobs_new: 4, jobs_updated: 1, jobs_skipped: 5, started_at: '2026-12-20T10:00:00.000Z' }, ...over,
});
const status = (over = {}) => ({
  sources: 2, active_sources: 2, failed_sources: 0, total_discovered: 12, new_recently: 5, recent_days: 7, last_run: null, scheduled_enabled: true, interval_hours: 12,
  next_check_at: null, runner_running: true, queued: { all: null, source_ids: [] }, health: 'ok', ...over,
});

describe('discovery API client', () => {
  it('calls the discovery endpoints', async () => {
    await jobDiscoveryApi.addSource({ platform: 'lever', board: 'globex', company_name: 'Globex' });
    await jobDiscoveryApi.setEnabled(3, false);
    await jobDiscoveryApi.setEnabled(3, true);
    await jobDiscoveryApi.runSource(3);
    await jobDiscoveryApi.retrySource(3);
    await jobDiscoveryApi.runAll();
    await jobDiscoveryApi.runs(3, 5);
    await jobDiscoveryApi.savePreferences({ keywords: ['sre'] });
    await jobDiscoveryApi.deleteSource(3);
    expect(calls).toEqual([
      ['post', '/job-discovery/sources', { platform: 'lever', board: 'globex', company_name: 'Globex' }],
      ['post', '/job-discovery/sources/3/disable', undefined],
      ['post', '/job-discovery/sources/3/enable', undefined],
      ['post', '/job-discovery/sources/3/run', undefined],
      ['post', '/job-discovery/sources/3/retry', undefined],
      ['post', '/job-discovery/run', undefined],
      ['get', '/job-discovery/sources/3/runs', { limit: 5 }],
      ['put', '/job-discovery/preferences', { keywords: ['sre'] }],
      ['delete', '/job-discovery/sources/3'],
    ]);
  });
});

describe('source management helpers', () => {
  it('validates the add-board form before sending', () => {
    expect(lib.validateSource({ platform: 'greenhouse', board: ' ', company_name: '' })).toEqual({ board: expect.any(String), company_name: 'Company name is required' });
    expect(lib.validateSource({ platform: 'workday', board: 'x', company_name: 'X' })).toHaveProperty('platform');
    expect(lib.validateSource({ platform: 'ashby', board: 'https://jobs.ashbyhq.com/acme', company_name: 'Acme' })).toEqual({});
  });

  it('turns server errors into clear messages', () => {
    expect(lib.discoveryErrorMessage({ code: 'DUPLICATE_SOURCE', message: 'x' })).toBe('You already follow this board.');
    expect(lib.discoveryErrorMessage({ code: 'INVALID_BOARD', message: 'evil.com is not a Lever job board host.' })).toBe('evil.com is not a Lever job board host.');
    expect(lib.discoveryErrorMessage({ code: 'NETWORK_ERROR', message: 'Cannot reach the server. Is the backend running?' })).toMatch(/Cannot reach the server/);
    // 429 from the discovery-run limit: the server's explanation is shown as is.
    expect(lib.discoveryErrorMessage({ status: 429, code: 'RATE_LIMITED', message: 'Too many discovery runs requested. Runs already queued will still happen; wait a few minutes before starting more.' })).toMatch(/Too many discovery runs requested/);
    expect(lib.queuedMessage({ deduplicated: true })).toBe('Discovery is already queued');
    expect(lib.queuedMessage({ deduplicated: false, runner_running: false })).toMatch(/when the background runner is on/);
  });

  it('health badges and actions follow the source state', () => {
    expect(lib.sourceHealth(source())).toEqual({ tone: 'green', label: 'Healthy' });
    expect(lib.sourceHealth(source({ enabled: false }))).toMatchObject({ label: 'Off' });
    expect(lib.sourceHealth(source({ consecutive_failures: 3 }))).toEqual({ tone: 'red', label: 'Failing (3×)' });
    expect(lib.sourceHealth(source({ last_run_at: null, latest_run: null }))).toMatchObject({ label: 'Not run yet' });
    expect(lib.sourceHealth(source(), { queued: true })).toMatchObject({ label: 'Queued' });
    expect(lib.sourceActions(source())).toEqual(['run', 'disable', 'history', 'delete']);
    expect(lib.sourceActions(source({ enabled: false, latest_run: { status: 'failed' } }))).toEqual(['retry', 'enable', 'history', 'delete']);
  });

  it('converts preferences to and from the form, dropping empty entries', () => {
    const prefs = { keywords: ['backend', 'SRE'], locations: [], workplace_types: ['remote'], employment_types: [], experience_keywords: [], scheduled_enabled: true, interval_hours: 6 };
    const form = lib.prefsToForm(prefs);
    expect(form.keywords).toBe('backend, SRE');
    expect(lib.formToPrefs({ ...form, locations: 'Pune,, Bengaluru\nRemote ', interval_hours: '24' })).toMatchObject({ locations: ['Pune', 'Bengaluru', 'Remote'], interval_hours: 24, keywords: ['backend', 'SRE'] });
    expect(lib.toggleIn(['remote'], 'hybrid')).toEqual(['remote', 'hybrid']);
    expect(lib.toggleIn(['remote'], 'remote')).toEqual([]);
  });
});

describe('source list', () => {
  it('shows an empty state', () => {
    expect(text(render(<SourceList sources={[]} onAction={() => {}} />))).toContain('No job boards yet');
  });

  it('shows health, last success, last error and wires the actions', () => {
    const failing = source({ id: 4, company_name: 'Globex', platform_label: 'Lever', consecutive_failures: 1, last_error: 'The Lever board “globex” was not found.', last_error_at: '2026-12-20T11:00:00.000Z', latest_run: { status: 'failed', error: 'not found' } });
    const html = text(render(<SourceList sources={[source(), failing]} onAction={() => {}} />));
    expect(html).toContain('Healthy');
    expect(html).toContain('Last run failed');
    expect(html).toContain('Last error');
    expect(html).toContain('was not found');
    expect(html).toContain('10 seen · 4 new · 1 updated · 5 skipped');
    const seen = [];
    const tree = SourceList({ sources: [failing], onAction: (s, a) => seen.push([s.id, a]) });
    for (const c of clickables(tree)) c.onClick();
    expect(seen).toEqual([[4, 'run'], [4, 'retry'], [4, 'disable'], [4, 'history'], [4, 'delete']]);
  });

  it('marks the running action and disables the others on that source', () => {
    const tree = SourceList({ sources: [source()], busy: { id: 3, action: 'run' }, onAction: () => {} });
    const byLabel = Object.fromEntries(clickables(tree).map((c) => [c.label, c.props]));
    expect(byLabel.Run.loading).toBe(true);
    expect(byLabel.Delete.disabled).toBe(true);
  });

  it('renders the add-board form with the platform hint', () => {
    const html = render(<SourceForm onAdded={() => {}} />);
    expect(html).toContain('Board identifier or URL');
    expect(html).toContain('https://boards.greenhouse.io/acme');
    expect(text(html)).toContain('Greenhouse Lever Ashby');
  });
});

describe('overview, strip and history', () => {
  it('summarises discovery and runs all sources', () => {
    let ran = 0;
    const tree = DiscoveryOverview({ status: status({ last_run: { started_at: '2026-12-20T10:00:00.000Z', company_name: 'Acme', status: 'succeeded', jobs_seen: 3, jobs_new: 1 } }), running: false, onRunAll: () => ran++ });
    const html = text(render(tree));
    expect(html).toMatch(/Sources 2 Active 2 Failing 0 Jobs discovered 12 New \(last 7 days\) 5/);
    expect(html).toContain('All sources healthy');
    expect(html).toContain('Checks every 12 h');
    expect(html).toContain('Acme: 3 seen · 1 new');
    clickables(tree).find((c) => c.label === 'Run discovery now').onClick();
    expect(ran).toBe(1);
  });

  it('cannot run with no active sources, and explains a stopped runner or schedule', () => {
    const tree = DiscoveryOverview({ status: status({ active_sources: 0, health: 'paused' }), onRunAll: () => {} });
    expect(clickables(tree).find((c) => c.label === 'Run discovery now').props.disabled).toBe(true);
    expect(lib.scheduleText(status({ runner_running: false }))).toMatch(/runner is on \(it is stopped\)/);
    expect(lib.scheduleText(status({ scheduled_enabled: false }))).toBe('Automatic discovery is off (turn it on in discovery preferences) · manual runs work');
  });

  it('the Job Feed strip invites setup, then shows a compact status', () => {
    expect(render(<DiscoveryStripView status={status({ sources: 0, active_sources: 0, health: 'no_sources' })} />)).toContain('href="/feed/discovery"');
    const html = text(render(<DiscoveryStripView status={status({ failed_sources: 1, health: 'degraded' })} />));
    expect(html).toContain('Discovery: 2 of 2 boards active · 5 new in 7 days');
    expect(html).toContain('Some sources failing');
    expect(DiscoveryStripView({ status: undefined })).toBeNull();
  });

  it('lists run history with errors', () => {
    const html = text(render(<RunList runs={[{ id: 1, status: 'failed', trigger: 'retry', started_at: '2026-12-20T10:00:00.000Z', error: 'HTTP 503' }, { id: 2, status: 'succeeded', trigger: 'scheduled', started_at: '2026-12-19T10:00:00.000Z', jobs_seen: 2, jobs_new: 0 }]} />));
    expect(html).toContain('Retry');
    expect(html).toContain('HTTP 503');
    expect(html).toContain('Scheduled');
    expect(text(render(<RunList runs={[]} />))).toContain('No runs yet');
  });
});

describe('pages and the feed', () => {
  it('the discovery page and preferences card show loading states first', () => {
    expect(render(<JobDiscoveryPage />)).toContain('aria-label="Loading discovery"');
    expect(text(render(<JobDiscoveryPage />))).toContain('Job discovery');
    expect(text(render(<DiscoveryPreferencesCard />))).toContain('Job discovery preferences');
  });

  it('job cards show where a discovered job came from and why it matched', () => {
    const job = {
      id: 7, title: 'Backend Engineer', company_name: 'Acme', location: 'Pune', workplace_type: null, employment_type: null, description_preview: 'APIs', job_url: 'https://job-boards.greenhouse.io/acme/jobs/1',
      source_type: 'greenhouse', created_at: '2026-12-18 09:00:00', feed_status: 'new', tracked: false,
      discovery: { platform: 'greenhouse', platform_label: 'Greenhouse', source_company: 'Acme', posted_at: '2026-12-01T14:00:00.000Z', last_seen_at: '2026-12-20T10:00:00.000Z', match_reasons: ['Title matches “backend”', 'Not stated in the posting: work mode'] },
    };
    const html = text(render(<JobCard job={job} onAction={() => {}} onOpen={() => {}} />, '/feed'));
    expect(html).toContain('Why it matched: Title matches “backend” · Not stated in the posting: work mode');
    expect(html).toContain('Found on Greenhouse · Acme');
    expect(html).toContain('Posted');
    const manual = text(render(<JobCard job={{ ...job, discovery: null }} onAction={() => {}} onOpen={() => {}} />, '/feed'));
    expect(manual).not.toContain('Why it matched');
  });
});
