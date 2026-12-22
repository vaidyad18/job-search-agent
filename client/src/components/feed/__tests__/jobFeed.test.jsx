import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';

const calls = [];
let nextResponse = null;
vi.mock('../../../api/client.js', () => ({
  http: {
    get: vi.fn((url, cfg) => (calls.push(['get', url, cfg?.params]), nextResponse ?? Promise.resolve({ data: { items: [], total: 0, page: 1, page_size: 20, pages: 1, counts: {} } }))),
    post: vi.fn((url, body) => (calls.push(['post', url, body]), nextResponse ?? Promise.resolve({ data: { id: 1 } }))),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  unwrap: (p) => p.then((r) => r.data),
}));

const { jobFeedApi } = await import('../../../api/jobFeed.js');
const { default: JobCard } = await import('../JobCard.jsx');
const { default: FeedFilters } = await import('../FeedFilters.jsx');
const { default: JobFeedPage, FeedResults, FeedTabs } = await import('../../../pages/JobFeedPage.jsx');
const { default: AddJobPage } = await import('../../../pages/jobs/AddJobPage.jsx');
const { ToastProvider } = await import('../../../context/ToastContext.jsx');
const flow = await import('../../../lib/jobFeed.js');

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});
beforeEach(() => {
  calls.length = 0;
  nextResponse = null;
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const render = (el, path = '/feed') => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}><ToastProvider>{el}</ToastProvider></MemoryRouter>);
const job = (over = {}) => ({
  id: 7, title: 'Backend Engineer', company_name: 'Acme', location: 'Pune, India', workplace_type: 'hybrid', employment_type: 'full_time',
  experience_text: '3-5 years', description_preview: 'Build payment APIs.', job_url: 'https://jobs.lever.co/acme/7', source_type: 'lever',
  created_at: '2026-12-18 09:00:00', feed_status: 'new', application_id: null, application_status: null, tracked: false, ...over,
});

/** Walk a React element tree (hook-free components only) and collect clickable elements with their text. */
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
const click = (tree, label) => {
  const c = clickables(tree).find((x) => x.label === label);
  if (!c) throw new Error(`No clickable "${label}" in ${clickables(tree).map((x) => x.label).join(', ')}`);
  c.onClick();
  return c;
};

describe('feed helpers', () => {
  it('builds query parameters from filters and drops nothing the user set', () => {
    expect(flow.feedParams({ view: 'saved', page: 2, filters: { ...flow.EMPTY_FILTERS, search: '  go  ', workplace_type: 'remote', since_days: '7', sort: 'oldest' } })).toEqual({
      view: 'saved', page: 2, page_size: 20, search: 'go', location: '', workplace_type: 'remote', employment_type: '', since_days: '7', min_score: '', sort: 'oldest',
    });
    expect(flow.hasActiveFilters(flow.EMPTY_FILTERS)).toBe(false);
    expect(flow.hasActiveFilters({ ...flow.EMPTY_FILTERS, sort: 'oldest' })).toBe(false); // sorting is not a filter
    expect(flow.hasActiveFilters({ ...flow.EMPTY_FILTERS, location: 'Pune' })).toBe(true);
  });

  it('shows experience only as stated', () => {
    expect(flow.experienceLabel({ experience_text: '2+ yrs' })).toBe('2+ yrs');
    expect(flow.experienceLabel({ experience_min: 2, experience_max: 4 })).toBe('2–4 years');
    expect(flow.experienceLabel({ experience_min: 3 })).toBe('3+ years');
    expect(flow.experienceLabel({})).toBeNull();
  });

  it('offers actions by state; tracked jobs cannot be unsaved or dismissed from the feed', () => {
    expect(flow.feedActionsFor(job())).toEqual(['save', 'track', 'dismiss']);
    expect(flow.feedActionsFor(job({ feed_status: 'saved' }))).toEqual(['unsave', 'track', 'dismiss']);
    expect(flow.feedActionsFor(job({ feed_status: 'dismissed' }))).toEqual(['restore', 'track']);
    expect(flow.feedActionsFor(job({ feed_status: 'saved', tracked: true, application_id: 3 }))).toEqual(['open_tracker']);
  });

  it('applies an action result to the current page: updates in place, or removes it from views it no longer belongs to', () => {
    const page = { items: [job({ id: 1 }), job({ id: 2 })], total: 2, counts: { new: 2, saved: 0, dismissed: 0 } };
    const saved = flow.applyFeedUpdate(page, { id: 1, feed_status: 'saved', application_id: null }, 'active');
    expect(saved.items.map((j) => [j.id, j.feed_status])).toEqual([[1, 'saved'], [2, 'new']]);
    expect(saved.counts).toEqual({ new: 1, saved: 1, dismissed: 0 });
    const dismissed = flow.applyFeedUpdate(page, { id: 2, feed_status: 'dismissed', application_id: null }, 'active');
    expect(dismissed.items.map((j) => j.id)).toEqual([1]);
    expect(dismissed.total).toBe(1);
    expect(dismissed.counts).toEqual({ new: 1, saved: 0, dismissed: 1 });
    const tracked = flow.applyFeedUpdate(page, { id: 1, feed_status: 'saved', application_id: 9, application_status: 'saved' }, 'new');
    expect(tracked.items.map((j) => j.id)).toEqual([2]); // left the "New" view
    expect(flow.applyFeedUpdate(page, { id: 99, feed_status: 'saved' }, 'active')).toBe(page); // unknown job: unchanged
  });

  it('explains duplicates and errors', () => {
    expect(flow.duplicateMessage({ feed_status: 'new' })).toBe('This job is already in your feed.');
    expect(flow.duplicateMessage({ feed_status: 'dismissed' })).toMatch(/dismissed this job earlier/);
    expect(flow.duplicateMessage({ tracked: true })).toBe('This job is already being tracked.');
    expect(flow.feedErrorMessage({ code: 'JOB_TRACKED' })).toMatch(/being tracked/);
    expect(flow.feedErrorMessage({ code: 'NETWORK_ERROR', message: 'Cannot reach the server. Is the backend running?' })).toBe('Cannot reach the server. Is the backend running?');
    expect(flow.feedErrorMessage({})).toBe('Something went wrong. Try again.');
    expect(flow.hostOf('https://www.example.com/jobs/1')).toBe('example.com');
    expect(flow.hostOf('not a url')).toBeNull();
  });
});

describe('job feed API client', () => {
  it('calls the feed endpoints', async () => {
    await jobFeedApi.list({ view: 'saved', search: '', page: 2 });
    await jobFeedApi.add({ title: 'x', company: { name: 'y' } });
    await jobFeedApi.action(7, 'dismiss');
    await jobFeedApi.track(7);
    expect(calls).toEqual([
      ['get', '/job-feed', { view: 'saved', page: 2 }], // blank values dropped
      ['post', '/job-feed', { title: 'x', company: { name: 'y' } }],
      ['post', '/job-feed/7/dismiss', undefined],
      ['post', '/job-feed/7/track', undefined],
    ]);
  });

  it('surfaces API errors as rejections', async () => {
    nextResponse = Promise.reject({ status: 409, code: 'JOB_TRACKED', message: 'tracked' });
    await expect(jobFeedApi.action(7, 'dismiss')).rejects.toMatchObject({ code: 'JOB_TRACKED' });
  });
});

describe('job card', () => {
  it('shows every stored detail, the source, a safe link to the original posting and the date discovered', () => {
    const t = text(render(<JobCard job={job()} onAction={() => {}} onOpen={() => {}} />));
    for (const s of ['Backend Engineer', 'Acme', 'Pune, India', 'Hybrid', 'Full-time', '3-5 years', 'Build payment APIs.', 'Lever', 'jobs.lever.co', 'Discovered', 'New']) expect(t).toContain(s);
    const html = render(<JobCard job={job()} onAction={() => {}} onOpen={() => {}} />);
    expect(html).toMatch(/href="https:\/\/jobs\.lever\.co\/acme\/7" target="_blank" rel="noopener noreferrer"/);
  });

  it('leaves missing details out instead of inventing them', () => {
    const t = text(render(<JobCard job={job({ location: null, workplace_type: null, employment_type: null, experience_text: null, description_preview: null, job_url: null, source_type: 'manual' })} onAction={() => {}} onOpen={() => {}} />));
    expect(t).toContain('No job description saved yet.');
    expect(t).toContain('Added manually');
    for (const s of ['null', 'undefined', 'Hybrid', 'Full-time', 'years']) expect(t).not.toContain(s);
  });

  it('buttons call the right action, and the details link opens the job', () => {
    const onAction = vi.fn();
    const onOpen = vi.fn();
    const tree = JobCard({ job: job(), onAction, onOpen });
    click(tree, 'Save');
    click(tree, 'Track');
    click(tree, 'Dismiss');
    click(tree, 'Details');
    expect(onAction.mock.calls.map((c) => c[1])).toEqual(['save', 'track', 'dismiss']);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
    click(JobCard({ job: job({ feed_status: 'dismissed' }), onAction, onOpen }), 'Restore');
    click(JobCard({ job: job({ feed_status: 'saved' }), onAction, onOpen }), 'Saved'); // the "Saved" toggle unsaves
    expect(onAction.mock.calls.slice(3).map((c) => c[1])).toEqual(['restore', 'unsave']);
  });

  it('a tracked job links to the tracker and offers no unsave or dismiss', () => {
    const t = text(render(<JobCard job={job({ feed_status: 'saved', tracked: true, application_id: 3, application_status: 'applied' })} onAction={() => {}} onOpen={() => {}} />));
    expect(t).toContain('Tracked');
    expect(t).toContain('Applied');
    expect(t).toContain('Open in tracker');
    expect(t).not.toMatch(/\bDismiss\b/);
  });

  it('disables the other actions while one is running', () => {
    const tree = JobCard({ job: job(), busy: 'save', onAction: () => {}, onOpen: () => {} });
    const byLabel = Object.fromEntries(clickables(tree).map((c) => [c.label, c.props]));
    expect(byLabel.Save.loading).toBe(true);
    expect(byLabel.Dismiss.disabled).toBe(true);
  });
});

describe('feed results: loading, error, empty and list states', () => {
  const props = { view: 'active', filtered: false, busy: null, onAction: () => {}, onOpen: () => {} };
  it('loading', () => {
    expect(render(<FeedResults {...props} state={{ loading: true, data: undefined }} />)).toContain('aria-busy="true"');
  });
  it('API error with a retry button', () => {
    const reload = vi.fn();
    const html = render(<FeedResults {...props} state={{ loading: false, error: { code: 'NETWORK_ERROR', message: 'Cannot reach the server. Is the backend running?' }, data: undefined, reload }} />);
    expect(text(html)).toContain('Cannot reach the server. Is the backend running?');
    expect(text(html)).toContain('Try again');
  });
  it('empty feed, empty filtered result and empty dismissed view', () => {
    const empty = { loading: false, data: { items: [], total: 0 } };
    expect(text(render(<FeedResults {...props} state={empty} />))).toContain('Your job feed is empty');
    expect(render(<FeedResults {...props} state={empty} />)).toContain('href="/feed/new"');
    expect(text(render(<FeedResults {...props} filtered state={empty} />))).toContain('No jobs match these filters');
    expect(text(render(<FeedResults {...props} view="dismissed" state={empty} />))).toContain('No dismissed jobs');
  });
  it('lists jobs', () => {
    const html = render(<FeedResults {...props} state={{ loading: false, data: { items: [job({ id: 1 }), job({ id: 2, title: 'SRE' })], total: 2 } }} />);
    expect((html.match(/data-testid="job-card"/g) || []).length).toBe(2);
  });
});

describe('tabs, filters and pages', () => {
  it('tabs show counts and switch views', () => {
    const onChange = vi.fn();
    expect(text(render(<FeedTabs view="active" counts={{ new: 2, saved: 1, dismissed: 4 }} onChange={onChange} />))).toBe('Feed 3 New 2 Saved 1 Dismissed 4');
    const tree = FeedTabs({ view: 'active', counts: {}, onChange });
    clickables(tree).find((c) => c.label.startsWith('Dismissed')).onClick();
    expect(onChange).toHaveBeenCalledWith('dismissed');
  });

  it('filters render every control and clearing keeps the sort', () => {
    const html = render(<FeedFilters filters={{ ...flow.EMPTY_FILTERS, location: 'Pune', sort: 'oldest' }} onChange={() => {}} />);
    for (const label of ['Search jobs', 'Filter by location', 'Filter by work mode', 'Filter by employment type', 'Filter by date discovered', 'Sort jobs']) expect(html).toContain(`aria-label="${label}"`);
    const onChange = vi.fn();
    click(FeedFilters({ filters: { ...flow.EMPTY_FILTERS, location: 'Pune', sort: 'oldest' }, onChange }), 'Clear filters');
    expect(onChange).toHaveBeenCalledWith({ ...flow.EMPTY_FILTERS, sort: 'oldest' });
  });

  it('the Job Feed page renders its header, add button, tabs and filters', () => {
    const t = text(render(<JobFeedPage />));
    for (const s of ['Job Feed', 'Add job', 'Feed', 'Saved', 'Dismissed']) expect(t).toContain(s);
    expect(render(<JobFeedPage />)).toContain('href="/feed/new"');
  });

  it('the add page in feed mode says where the job goes; the default add page is unchanged', () => {
    expect(text(render(<AddJobPage target="feed" />, '/feed/new'))).toContain('Add job to your feed');
    const t = text(render(<AddJobPage />, '/jobs/new'));
    expect(t).toContain('Add job');
    expect(t).not.toContain('your feed');
  });
});
