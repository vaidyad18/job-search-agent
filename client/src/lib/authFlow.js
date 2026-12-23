/**
 * Pure helpers for the sign-in gate (kept separate so they can be tested without a browser).
 *
 * status: 'checking' | 'open' (no sign-in configured: local use) | 'signed-in' | 'signed-out' | 'unreachable'
 */
export function statusFromSession(session) {
  if (!session || session.required === false) return 'open';
  return session.authenticated ? 'signed-in' : 'signed-out';
}

/** What to show on the login screen for a failed sign-in. Never more specific than "incorrect password". */
export function loginErrorMessage(err) {
  switch (err?.code) {
    case 'LOGIN_FAILED':
      return 'Incorrect password.';
    case 'LOGIN_RATE_LIMITED':
      return 'Too many attempts. Wait a few minutes, then try again.';
    case 'CSRF_REJECTED':
      return 'This sign-in request was blocked. Open the site from its usual address and try again.';
    case 'NETWORK_ERROR':
    case 'TIMEOUT':
    case 'API_UNREACHABLE':
    case 'API_UNAVAILABLE':
      return 'The server is not reachable right now. Try again in a minute.';
    default:
      return err?.status >= 500 ? 'The server could not complete the sign-in. Try again shortly.' : 'Sign-in failed. Try again.';
  }
}

export const signedOutNotice = (reason) =>
  reason === 'expired' ? 'Your session ended. Sign in again to continue.' : reason === 'logged-out' ? 'You have signed out.' : null;
