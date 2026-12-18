import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import App from '../App.jsx';
import { ThemeProvider } from '../context/ThemeContext.jsx';
import { ToastProvider } from '../context/ToastContext.jsx';

// ThemeProvider reads the <html> class on first render; give the node test environment a minimal document.
beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});

const render = (path) =>
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <ThemeProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </ThemeProvider>
    </MemoryRouter>
  );
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// The redesign keeps two primary pages, but the older screens stay reachable so their features keep working.
const KEPT_ROUTES = [
  '/jobs', '/jobs/new', '/jobs/1', '/jobs/1/discover', '/jobs/1/campaign', '/companies', '/companies/1',
  '/contacts', '/contacts/1', '/applications', '/outreach', '/outreach/1', '/followups',
];

describe('routes (regression)', () => {
  it('renders the two primary pages inside the shell', () => {
    for (const path of ['/', '/dashboard']) {
      const html = render(path);
      expect(html).toContain('aria-label="Primary"');
      expect(text(html)).not.toMatch(/Page not found|404/);
    }
  });

  it.each(KEPT_ROUTES)('%s still renders its own screen, not the not-found page', (path) => {
    const html = render(path);
    expect(html).toContain('aria-label="Primary"');
    expect(text(html)).not.toMatch(/Page not found/i);
  });

  it('an unknown path shows the not-found page', () => {
    expect(text(render('/definitely-not-a-page'))).toMatch(/not found/i);
  });
});
