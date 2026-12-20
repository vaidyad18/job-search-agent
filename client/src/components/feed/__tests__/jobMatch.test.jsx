import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';

const calls = [];
vi.mock('../../../api/client.js', () => ({
  http: {
    get: vi.fn((url, cfg) => (calls.push(['get', url, cfg?.params]), Promise.resolve({ data: {} }))),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
  unwrap: (p) => p.then((r) => r.data),
}));

const { jobFeedApi } = await import('../../../api/jobFeed.js');
const m = await import('../../../lib/jobMatch.js');
const feed = await import('../../../lib/jobFeed.js');
const disc = await import('../../../lib/jobDiscovery.js');
const { MatchBadge, MatchSummary, MatchExplanation } = await import('../MatchDetails.jsx');
const { default: JobCard } = await import('../JobCard.jsx');
const { default: FeedFilters } = await import('../FeedFilters.jsx');
const { DiscoveryPreferencesForm } = await import('../../discovery/DiscoveryPreferencesCard.jsx');
const { ToastProvider } = await import('../../../context/ToastContext.jsx');

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});
beforeEach(() => {
  calls.length = 0;
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const render = (el) => renderToStaticMarkup(<MemoryRouter initialEntries={['/feed']}><ToastProvider>{el}</ToastProvider></MemoryRouter>);

// Shaped like the server's scoreJob() output (server/src/services/matching/scorer.js).
const MATCH = {
  score: 82,
  quality: 'strong',
  coverage: 0.9,
  components: [
    { key: 'title', label: 'Job title', status: 'match', detail: 'Title matches “Backend Engineer”', points: 39, max: 39 },
    { key: 'skills', label: 'Skills', status: 'partial', detail: 'Skills match Node.js', points: 14, max: 28 },
    { key: 'work_mode', label: 'Work mode', status: 'unknown', detail: 'Work mode not stated', points: 6, max: 11 },
  ],
  reasons: ['Title matches “Backend Engineer”', 'Skills match Node.js, AWS', 'Location matches Bengaluru', 'Employment type matches Full-time'],
  matched_skills: ['Node.js', 'AWS', 'PostgreSQL', 'Docker', 'Redis', 'Kafka'],
  missing_skills: ['Go'],
  avoided_skills: [],
  gaps: ['Work mode not stated'],
  mismatches: ['Asks for 6+ years; your range is 2–4', 'Mentions PHP (a skill you want to avoid)'],
};
const job = (over = {}) => ({
  id: 7, title: 'Backend Engineer', company_name: 'Acme', location: 'Bengaluru', workplace_type: null, employment_type: 'full_time', description_preview: 'APIs',
  job_url: 'https://jobs.lever.co/acme/7', source_type: 'lever', created_at: '2026-12-18 09:00:00', feed_status: 'new', tracked: false, match: MATCH, ...over,
});

describe('match display helpers', () => {
  it('maps quality to a label and tone, flagging limited information', () => {
    expect(m.qualityInfo('strong')).toEqual({ label: 'Strong match', tone: 'green', limited: false });
    expect(m.qualityInfo('fair_limited')).toEqual({ label: 'Fair match', tone: 'amber', limited: true });
    expect(m.qualityInfo('unscored')).toBeNull();
    expect(m.qualityInfo(null)).toBeNull();
  });

  it('summarises a match for a card without repeating the skills line as a reason', () => {
    const s = m.matchSummary(MATCH);
    expect(s).toMatchObject({ score: 82, label: 'Strong match', tone: 'green', skills: ['Node.js', 'AWS', 'PostgreSQL', 'Docker'], moreSkills: 2, moreConcerns: 1 });
    expect(s.reasons).toEqual(['Title matches “Backend Engineer”', 'Location matches Bengaluru']);
    expect(s.concern).toBe('Asks for 6+ years; your range is 2–4');
    expect(m.matchSummary({ ...MATCH, score: null })).toBeNull();
    expect(m.matchSummary(null)).toBeNull();
  });

  it('builds the breakdown rows and coverage text from the server data only', () => {
    expect(m.componentRows(MATCH).map((r) => [r.label, r.status.label, `${r.points}/${r.max}`])).toEqual([
      ['Job title', 'Matches', '39/39'],
      ['Skills', 'Partly matches', '14/28'],
      ['Work mode', 'Not stated', '6/11'],
    ]);
    expect(m.coverageText(0.9)).toBe('90% of what you care about is stated in the posting');
    expect(m.coverageText(null)).toBeNull();
  });

  it('builds the coverage chip and the separate recency note', () => {
    expect(m.coverageChip(MATCH)).toMatchObject({ limited: false, tone: 'gray', text: '90% stated' });
    expect(m.coverageChip({ score: 68, quality: 'good_limited', coverage: 0.35 })).toMatchObject({ limited: true, tone: 'amber', text: 'Limited info · 35% stated' });
    expect(m.coverageChip({ score: null, coverage: null })).toBeNull();
    expect(m.rankingText({ match_score: 100, age_adjustment: 10, ranking_score: 90 })).toBe('Ranked 90 · score 100 − 10 for age');
    expect(m.rankingText({ match_score: 94, age_adjustment: 3.3, ranking_score: 90.7 })).toBe('Ranked 90.7 · score 94 − 3.3 for age');
    expect(m.rankingText({ match_score: 94, age_adjustment: 0, ranking_score: 94 })).toBe('Ranked 94 · no age adjustment');
    expect(m.rankingText(undefined)).toBeNull();
  });

  it('describes cross-source duplicates', () => {
    expect(m.foundOnText({ found_on: [{}] })).toBeNull();
    expect(m.foundOnText({ found_on: [{}, {}] })).toBe('Also listed on 1 other board');
    expect(m.foundOnText({ found_on: [{}, {}, {}] })).toBe('Also listed on 2 other boards');
  });
});

describe('match components', () => {
  it('always shows how much of the posting the score is based on, and flags limited information clearly', () => {
    expect(text(render(<MatchBadge match={MATCH} />))).toBe('82 · Strong match 90% stated');
    const limited = render(<MatchBadge match={{ ...MATCH, score: 45, quality: 'fair_limited', coverage: 0.35 }} />);
    expect(text(limited)).toBe('45 · Fair match Limited info · 35% stated');
    expect(limited).toContain('bg-amber-50'); // a visible warning colour, not only a tooltip
    expect(renderToStaticMarkup(<MatchBadge match={{ score: null }} />)).toBe('');
  });

  it('the card summary shows matching skills, key reasons and the first concern', () => {
    const html = text(render(<MatchSummary match={MATCH} />));
    expect(html).toContain('Matching skills: Node.js AWS PostgreSQL Docker +2 more');
    expect(html).toContain('Title matches “Backend Engineer” · Location matches Bengaluru');
    expect(html).toContain('Asks for 6+ years; your range is 2–4 (+1 more)');
    expect(renderToStaticMarkup(<MatchSummary match={{ score: 50, reasons: [], matched_skills: [], mismatches: [] }} />)).toBe('');
  });

  it('the details explanation shows the breakdown, reasons, gaps, mismatches and missing skills', () => {
    const html = text(render(<MatchExplanation match={MATCH} />));
    for (const s of ['How well it fits', '82 · Strong match', '90% of what you care about is stated in the posting', 'Job title Matches', '39/39', 'Skills Partly matches', '14/28', 'Why it matched', 'Potential mismatches', 'Not stated in the posting Work mode not stated', 'Your skills it does not mention Go'])
      expect(html).toContain(s);
    expect(text(render(<MatchExplanation match={{ score: null }} />))).toContain('No relevance score');
    expect(renderToStaticMarkup(<MatchExplanation match={null} />)).toBe('');
  });
});

describe('job cards, filters, API and preferences', () => {
  it('job cards show the match summary and other boards; without a score they keep the discovery reasons', () => {
    const discovery = { platform: 'lever', platform_label: 'Lever', source_company: 'Acme', match_reasons: ['Title matches “backend”'], found_on: [{ platform_label: 'Lever', source_company: 'Acme' }, { platform_label: 'Greenhouse', source_company: 'Acme' }] };
    const html = text(render(<JobCard job={job({ discovery })} onAction={() => {}} onOpen={() => {}} />));
    expect(html).toContain('82 · Strong match');
    expect(html).toContain('Matching skills: Node.js');
    expect(html).toContain('Also listed on 1 other board');
    expect(html).not.toContain('Why it matched:');
    const unscored = text(render(<JobCard job={job({ discovery, match: { score: null } })} onAction={() => {}} onOpen={() => {}} />));
    expect(unscored).toContain('Why it matched: Title matches “backend”');
    expect(unscored).not.toContain('Strong match');
  });

  it('shows the recency adjustment apart from the score, only when ranked by relevance', () => {
    const ranked = text(render(<JobCard job={job({ ranking: { match_score: 82, age_adjustment: 4, ranking_score: 78 } })} onAction={() => {}} onOpen={() => {}} />));
    expect(ranked).toContain('82 · Strong match'); // the score itself is unchanged
    expect(ranked).toContain('Ranked 78 · score 82 − 4 for age');
    expect(text(render(<JobCard job={job()} onAction={() => {}} onOpen={() => {}} />))).not.toContain('Ranked');
  });

  it('after an edit, the card gets the edited details and the fresh score (never a stale one)', async () => {
    const page = { items: [job({ ranking: { match_score: 82, age_adjustment: 4, ranking_score: 78 } }), job({ id: 8 })], total: 2, counts: { new: 2 } };
    const updated = { id: 7, title: 'Office Manager', company_name: 'Acme', location: 'Pune', description: '  Runs   the office. ', feed_status: 'new', application_id: null };
    const fresh = { ...MATCH, score: 20, quality: 'weak', matched_skills: [], mismatches: ['“Office Manager” is not related to your target roles'] };
    const next = feed.applyFeedUpdate(page, updated, 'active', { match: fresh });
    const card = next.items[0];
    expect(card).toMatchObject({ title: 'Office Manager', location: 'Pune', description_preview: 'Runs the office.', match: { score: 20 }, ranking: { match_score: 20, age_adjustment: 4, ranking_score: 16 } });
    expect(text(render(<JobCard job={card} onAction={() => {}} onOpen={() => {}} />))).toContain('20 · Weak match');
    expect(next.items[1]).toBe(page.items[1]);
    // A save/dismiss response (no extra) keeps the score; a failed score fetch drops it instead of keeping a stale one.
    expect(feed.applyFeedUpdate(page, { id: 7, feed_status: 'saved' }, 'active').items[0].match).toBe(MATCH);
    expect(feed.applyFeedUpdate(page, updated, 'active', { match: null }).items[0]).toMatchObject({ match: null, ranking: undefined });

    // The panel's save step: update first, then fetch the fresh score.
    const order = [];
    const ok = await feed.saveJobEdits(7, { title: 'x' }, { update: async (id, v) => (order.push(['update', id, v]), updated), match: async (id) => (order.push(['match', id]), { job_id: id, match: fresh }) });
    expect(order).toEqual([['update', 7, { title: 'x' }], ['match', 7]]);
    expect(ok).toMatchObject({ updated, match: fresh });
    const noScore = await feed.saveJobEdits(7, {}, { update: async () => updated, match: async () => Promise.reject(new Error('offline')) });
    expect(noScore).toMatchObject({ updated, match: null });
    await expect(feed.saveJobEdits(7, {}, { update: async () => Promise.reject(Object.assign(new Error('dup'), { code: 'DUPLICATE_JOB' })), match: async () => ({}) })).rejects.toMatchObject({ code: 'DUPLICATE_JOB' });
  });

  it('offers relevance and score sorting and a minimum score filter, sent to the API', () => {
    const html = render(<FeedFilters filters={feed.EMPTY_FILTERS} onChange={() => {}} />);
    for (const s of ['Newest first', 'Oldest first', 'Most relevant', 'Highest match score', 'Any match score', 'Score 60+']) expect(html).toContain(s);
    expect(feed.feedParams({ filters: { ...feed.EMPTY_FILTERS, sort: 'relevance', min_score: '60' } })).toMatchObject({ sort: 'relevance', min_score: '60' });
    expect(feed.hasActiveFilters({ ...feed.EMPTY_FILTERS, min_score: '60' })).toBe(true);
    expect(feed.hasActiveFilters({ ...feed.EMPTY_FILTERS, sort: 'score' })).toBe(false);
  });

  it('fetches one job’s match explanation', async () => {
    await jobFeedApi.match(7);
    expect(calls).toEqual([['get', '/job-feed/7/match', undefined]]);
  });

  it('converts the new preferences to and from the form', () => {
    const prefs = { keywords: ['backend'], preferred_skills: ['Node.js', 'AWS'], avoid_skills: ['PHP'], experience_min: 2, experience_max: null, min_score: 40, weights: { title: 50 } };
    const form = disc.prefsToForm(prefs);
    expect(form).toMatchObject({ preferred_skills: 'Node.js, AWS', avoid_skills: 'PHP', experience_min: 2, experience_max: '', min_score: 40, weights: { ...disc.DEFAULT_WEIGHTS, title: 50 } });
    const back = disc.formToPrefs({ ...form, interval_hours: 12, experience_max: '5', min_score: '', weights: { ...form.weights, skills: '30' } });
    expect(back).toMatchObject({ preferred_skills: ['Node.js', 'AWS'], avoid_skills: ['PHP'], experience_min: 2, experience_max: 5, min_score: 0, weights: { ...disc.DEFAULT_WEIGHTS, title: 50, skills: 30 } });
    expect(disc.formToPrefs({ ...form, experience_min: '' }).experience_min).toBeNull();
    // Required ("strict") flags: all off unless saved on; the form sends every flag explicitly.
    expect(form.strict).toEqual({ title: false, location: false, work_mode: false, employment: false });
    expect(disc.prefsToForm({ strict: { location: true } }).strict).toEqual({ title: false, location: true, work_mode: false, employment: false });
    expect(disc.formToPrefs({ ...form, strict: { title: true } }).strict).toEqual({ title: true, location: false, work_mode: false, employment: false });
  });

  it('the preferences form shows every editable preference with its saved value', () => {
    const initial = { keywords: ['backend engineer'], locations: ['Bengaluru'], workplace_types: [], employment_types: [], experience_keywords: [], preferred_skills: ['Node.js'], avoid_skills: ['PHP'], experience_min: 2, experience_max: 5, min_score: 40, weights: disc.DEFAULT_WEIGHTS, scheduled_enabled: false, interval_hours: 12 };
    const html = render(<DiscoveryPreferencesForm initial={initial} />);
    for (const s of ['Target roles', 'Preferred skills', 'Skills to avoid', 'Your experience (years)', 'Minimum relevance score for new jobs', 'Score weights (advanced)', 'value="Node.js"', 'value="PHP"', 'value="40"', 'value="35"'])
      expect(html).toContain(s);
    // One "Required" switch per preference that can exclude jobs, off by default.
    const toggles = [...html.matchAll(/<input[^>]*aria-label="Require matching ([^"]+)"[^>]*>/g)];
    expect(toggles.map((t) => t[1])).toEqual(['title', 'location', 'work mode', 'employment type']);
    expect(toggles.every((t) => !/checked/.test(t[0]))).toBe(true);
    const strict = render(<DiscoveryPreferencesForm initial={{ ...initial, strict: { location: true } }} />);
    const on = [...strict.matchAll(/<input[^>]*aria-label="Require matching ([^"]+)"[^>]*>/g)].filter((t) => /checked/.test(t[0])).map((t) => t[1]);
    expect(on).toEqual(['location']);
  });
});
