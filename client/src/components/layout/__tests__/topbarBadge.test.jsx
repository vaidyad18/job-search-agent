import { describe, it, expect, vi, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';

// M8.5: the follow-up badge on "Dashboard" must leave room so it never covers the label beside it.
vi.mock('../../../hooks/useFollowupDueCount.js', () => ({ useFollowupDueCount: () => 8 }));
const { default: TopBar } = await import('../TopBar.jsx');
const { ThemeProvider } = await import('../../../context/ThemeContext.jsx');

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});

describe('M8.5 top bar badge', () => {
  it('the icon that carries the badge gets extra right margin, so the badge clears the label', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ThemeProvider>
          <TopBar onOpenPanel={() => {}} />
        </ThemeProvider>
      </MemoryRouter>
    );
    const dash = html.slice(html.indexOf('href="/dashboard"'));
    expect(dash.slice(0, 900)).toMatch(/class="relative sm:mr-2"/);
    expect(dash).toContain('>8</span>');
    expect(dash).toContain('(8 follow-ups due)');
  });
});
