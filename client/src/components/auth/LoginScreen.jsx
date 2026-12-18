import { useState } from 'react';
import { Lock, Sparkles } from 'lucide-react';
import { Button } from '../ui/index.jsx';

/**
 * Password sign-in. This screen is only the front door: the server refuses every API request without a valid session,
 * whatever the browser shows.
 */
export default function LoginScreen({ onSubmit, error, notice, busy }) {
  const [password, setPassword] = useState('');
  const submit = (e) => {
    e.preventDefault();
    if (!password || busy) return;
    onSubmit(password).finally(() => setPassword(''));
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-50 px-4 dark:bg-zinc-950">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900" aria-labelledby="login-title">
        <div className="mb-5 flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm">
            <Sparkles className="size-4" />
          </span>
          <h1 id="login-title" className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-white">
            Referral Agent
          </h1>
        </div>
        <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">Enter your password to continue.</p>
        {notice && !error && <p className="mb-3 rounded-md bg-zinc-100 px-3 py-2 text-sm text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">{notice}</p>}
        {/* A fixed, hidden user name helps password managers file the password for this site. */}
        <input type="text" name="username" autoComplete="username" value="owner" readOnly hidden />
        <label className="block">
          <span className="label">Password</span>
          <input
            type="password"
            name="password"
            className="input"
            autoComplete="current-password"
            autoFocus
            required
            maxLength={1024}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!error}
            aria-describedby={error ? 'login-error' : undefined}
          />
        </label>
        {error && (
          <p id="login-error" role="alert" className="mt-2 text-sm text-red-600">
            {error}
          </p>
        )}
        <Button type="submit" className="mt-5 w-full" loading={busy} disabled={!password} icon={Lock}>
          Sign in
        </Button>
      </form>
    </div>
  );
}
