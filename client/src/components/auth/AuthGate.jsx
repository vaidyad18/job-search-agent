import { useCallback, useEffect, useMemo, useState } from 'react';
import { authApi } from '../../api/auth.js';
import { setAuthRequiredHandler, setCsrfToken } from '../../api/client.js';
import { AuthContext } from '../../context/AuthContext.jsx';
import { loginErrorMessage, signedOutNotice, statusFromSession } from '../../lib/authFlow.js';
import { ErrorState, Spinner } from '../ui/index.jsx';
import LoginScreen from './LoginScreen.jsx';

/**
 * Shows the login screen until the server confirms a session. Refreshing keeps the session (HttpOnly cookie); an
 * expired session (any 401 AUTH_REQUIRED) returns here. The URL is left alone, so after signing in the user lands where
 * they were — including the Gmail OAuth return (/settings?gmail=…).
 */
export default function AuthGate({ children }) {
  const [status, setStatus] = useState('checking');
  const [reason, setReason] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState(null);

  const check = useCallback(async () => {
    setLoadError(null);
    try {
      const s = await authApi.session();
      setCsrfToken(s.csrfToken);
      setStatus(statusFromSession(s));
    } catch (err) {
      setLoadError(err);
      setStatus('unreachable');
    }
  }, []);

  useEffect(() => {
    check();
    setAuthRequiredHandler(() => {
      setReason('expired');
      setStatus((s) => (s === 'open' ? s : 'signed-out'));
    });
    return () => setAuthRequiredHandler(null);
  }, [check]);

  const signIn = useCallback(async (password) => {
    setBusy(true);
    setError(null);
    try {
      const s = await authApi.login(password);
      setCsrfToken(s.csrfToken);
      setReason(null);
      setStatus('signed-in');
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await authApi.logout();
    } finally {
      setCsrfToken(null);
      setReason('logged-out');
      setStatus('signed-out');
    }
  }, []);

  const value = useMemo(() => ({ required: status === 'signed-in', signOut }), [status, signOut]);

  if (status === 'checking') return <div className="flex min-h-screen items-center justify-center"><Spinner label="Loading…" /></div>;
  if (status === 'unreachable') return <div className="mx-auto max-w-md px-4 py-16"><ErrorState error={loadError} onRetry={check} /></div>;
  if (status === 'signed-out') return <LoginScreen onSubmit={signIn} error={error} notice={signedOutNotice(reason)} busy={busy} />;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
