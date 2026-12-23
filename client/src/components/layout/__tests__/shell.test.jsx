import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { PRIMARY_NAV, PANELS, isPanel, panelUrl } from '../navigation.js';
import TopBar from '../TopBar.jsx';
import HomePage from '../../../pages/HomePage.jsx';
import DashboardPage from '../../../pages/DashboardPage.jsx';
import { ThemeProvider } from '../../../context/ThemeContext.jsx';
import { normalizeJobUrl, overviewStats, OVERVIEW_STATS, sectionOrDefault, DASHBOARD_SECTIONS } from '../../../lib/homeFlow.js';

// ThemeProvider reads the <html> class on first render; give the node test environment a minimal document.
beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();
const render = (el, path = '/') => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>);

describe('app shell: primary pages', () => {
  it('has exactly Home, Job Feed and Dashboard in the primary navigation', () => {
    expect(PRIMARY_NAV.map((n) => [n.label, n.to])).toEqual([
      ['Home', '/'],
      ['Job Feed', '/feed'],
      ['Dashboard', '/dashboard'],
    ]);
  });

  it('renders the top bar with only those links plus a settings menu button', () => {
    const html = render(
      <ThemeProvider>
        <TopBar onOpenPanel={() => {}} />
      </ThemeProvider>
    );
    const navHtml = html.match(/<nav[^>]*aria-label="Primary"[^>]*>([\s\S]*?)<\/nav>/)[1];
    expect((navHtml.match(/<a\b/g) || []).length).toBe(3);
    expect(text(navHtml)).toBe('Home Job Feed Dashboard');
    expect(html).toContain('aria-label="Settings menu"');
    for (const removed of ['Find Jobs', 'Contacts', 'Email Outreach', 'Follow-ups', 'My Profile']) expect(text(html)).not.toContain(removed);
  });

  it('moves profile and settings into a panel, and old /settings links keep their query (Gmail OAuth return)', () => {
    expect(PANELS.map((p) => p.id)).toEqual(['profile', 'settings']);
    expect(isPanel('settings')).toBe(true);
    expect(isPanel('jobs')).toBe(false);
    expect(panelUrl('settings', '?gmail=connected')).toBe('/?gmail=connected&panel=settings');
    expect(panelUrl('settings', '?gmail=error&reason=denied')).toBe('/?gmail=error&reason=denied&panel=settings');
    expect(panelUrl('profile')).toBe('/?panel=profile');
  });
});

describe('Home page', () => {
  it('shows the brand, heading, a single job URL input and the Find People button', () => {
    const html = render(<HomePage />);
    const t = text(html);
    expect(t).toContain('Referral Agent');
    expect(t).toContain('Find your next referral.');
    expect((html.match(/<input\b/g) || []).length).toBe(1);
    expect(html).toMatch(/<input[^>]*id="job-url"[^>]*>/);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Find People/);
  });

  it('validates the pasted link before anything is sent', () => {
    expect(normalizeJobUrl('')).toMatchObject({ ok: false });
    expect(normalizeJobUrl('   ')).toMatchObject({ ok: false });
    expect(normalizeJobUrl('not a link')).toMatchObject({ ok: false });
    expect(normalizeJobUrl('ftp://jobs.example.com/1')).toMatchObject({ ok: false });
    expect(normalizeJobUrl('javascript:alert(1)')).toMatchObject({ ok: false });
    expect(normalizeJobUrl('localhost')).toMatchObject({ ok: false });
    expect(normalizeJobUrl('boards.greenhouse.io/acme/jobs/123')).toEqual({ ok: true, url: 'https://boards.greenhouse.io/acme/jobs/123' });
    expect(normalizeJobUrl('  https://jobs.lever.co/acme/abc  ')).toEqual({ ok: true, url: 'https://jobs.lever.co/acme/abc' });
  });
});

describe('Dashboard page', () => {
  it('maps overview numbers only from the persisted summary; missing values are "not available", never invented', () => {
    expect(overviewStats(undefined).every((s) => s.value === null)).toBe(true);
    const stats = overviewStats({ stats: { jobs: 3, contacts: 12, emailsSent: 5, replies: 1, followupsDue: 0, offers: 9 } });
    expect(stats.map((s) => [s.key, s.value])).toEqual([
      ['jobs', 3],
      ['contacts', 12],
      ['emailsSent', 5],
      ['replies', 1],
      ['followupsDue', 0],
    ]);
    expect(overviewStats({ stats: { jobs: 'x' } })[0].value).toBeNull();
    expect(OVERVIEW_STATS.map((s) => s.label)).toEqual(['Jobs tracked', 'People discovered', 'Emails sent', 'Replies received', 'Follow-ups due']);
  });

  it('renders loading skeletons (no numbers) before data arrives, and all four sections on one page', () => {
    const html = render(<DashboardPage />, '/dashboard');
    const overview = html.slice(html.indexOf('Overview'), html.indexOf('aria-label="Activity"'));
    expect(text(overview)).not.toMatch(/\d/);
    expect((overview.match(/animate-pulse/g) || []).length).toBe(5);
    expect(DASHBOARD_SECTIONS.map((s) => s.label)).toEqual(['Jobs', 'Email outreach', 'Follow-ups', 'Replies', 'Performance']);
    for (const s of DASHBOARD_SECTIONS) expect(html).toContain(`>${s.label}</button>`);
    expect(sectionOrDefault('nope')).toBe('jobs');
    expect(sectionOrDefault('replies')).toBe('replies');
  });
});
