import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { loginErrorMessage, signedOutNotice, statusFromSession } from '../authFlow.js';
import { withCsrf, handleResponseError, setCsrfToken, setAuthRequiredHandler } from '../../api/client.js';
import LoginScreen from '../../components/auth/LoginScreen.jsx';
import TopBar from '../../components/layout/TopBar.jsx';
import { AuthContext } from '../../context/AuthContext.jsx';
import { ThemeProvider } from '../../context/ThemeContext.jsx';

beforeAll(() => {
  globalThis.document ??= { documentElement: { classList: { contains: () => false } } };
});
afterEach(() => {
  setCsrfToken(null);
  setAuthRequiredHandler(null);
});

describe('sign-in gate state', () => {
  it('maps the server session to a view', () => {
    expect(statusFromSession({ required: false, authenticated: false })).toBe('open');
    expect(statusFromSession({ required: true, authenticated: true })).toBe('signed-in');
    expect(statusFromSession({ required: true, authenticated: false })).toBe('signed-out');
  });

  it('keeps login errors generic', () => {
    expect(loginErrorMessage({ status: 401, code: 'LOGIN_FAILED' })).toBe('Incorrect password.');
    expect(loginErrorMessage({ status: 429, code: 'LOGIN_RATE_LIMITED' })).toMatch(/Too many attempts/);
    expect(loginErrorMessage({ status: 0, code: 'NETWORK_ERROR' })).toMatch(/not reachable/);
    expect(loginErrorMessage({ status: 502, code: 'PROXY_AUTH_REJECTED' })).toMatch(/could not complete/);
    expect(signedOutNotice('expired')).toMatch(/session ended/);
    expect(signedOutNotice(null)).toBeNull();
  });
});

describe('API client: CSRF token and expired sessions', () => {
  it('adds X-CSRF-Token to state-changing requests only, and only once a token is known', () => {
    expect(withCsrf({ method: 'post', headers: {} }).headers['X-CSRF-Token']).toBeUndefined();
    setCsrfToken('tok123');
    expect(withCsrf({ method: 'post', headers: {} }).headers['X-CSRF-Token']).toBe('tok123');
    expect(withCsrf({ method: 'delete', headers: {} }).headers['X-CSRF-Token']).toBe('tok123');
    expect(withCsrf({ method: 'get', headers: {} }).headers['X-CSRF-Token']).toBeUndefined();
  });

  it('a 401 AUTH_REQUIRED signals the gate and forgets the token; a wrong password does not', async () => {
    let calls = 0;
    setAuthRequiredHandler(() => calls++);
    setCsrfToken('tok123');
    await expect(handleResponseError({ response: { status: 401, data: { error: { code: 'LOGIN_FAILED', message: 'Incorrect password' } } } })).rejects.toMatchObject({ code: 'LOGIN_FAILED' });
    expect(calls).toBe(0);
    await expect(handleResponseError({ response: { status: 401, data: { error: { code: 'AUTH_REQUIRED', message: 'Sign in' } } } })).rejects.toMatchObject({ status: 401, code: 'AUTH_REQUIRED' });
    expect(calls).toBe(1);
    expect(withCsrf({ method: 'post', headers: {} }).headers['X-CSRF-Token']).toBeUndefined();
  });
});

describe('login screen and sign-out', () => {
  it('renders a password form with no app content', () => {
    const html = renderToStaticMarkup(<LoginScreen onSubmit={async () => {}} error={null} notice="Your session ended. Sign in again to continue." busy={false} />);
    expect(html).toContain('type="password"');
    expect(html).toMatch(/autocomplete="current-password"/i);
    expect(html).toMatch(/Sign in/);
    expect(html).toMatch(/session ended/);
    expect(html).not.toContain('aria-label="Primary"');
  });

  it('shows the error from a failed attempt', () => {
    const html = renderToStaticMarkup(<LoginScreen onSubmit={async () => {}} error="Incorrect password." notice={null} busy={false} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Incorrect password.');
  });

  it('the top bar renders with and without sign-in configured', () => {
    for (const required of [false, true]) {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <ThemeProvider>
            <AuthContext.Provider value={{ required, signOut: async () => {} }}>
              <TopBar onOpenPanel={() => {}} />
            </AuthContext.Provider>
          </ThemeProvider>
        </MemoryRouter>
      );
      expect(html).toContain('aria-label="Settings menu"');
    }
  });
});
