import { useState, type FormEvent } from 'react';
import { loginBodySchema, signupBodySchema } from '@mirro/shared';

import { api, ApiError } from './api';
import { navigate } from './router';
import { saveSession } from './session';
import { ThemeToggle } from './ThemeToggle';
import { ui } from './ui';

interface AuthScreenProps {
  /** Where to go after signing in, e.g. a board the user was sent here from. */
  next: string;
}

export function AuthScreen({ next }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);

    // Validate on the client with the same schemas the API uses, so the errors are clear.
    const login = loginBodySchema.safeParse({ email, password });
    const signup = signupBodySchema.safeParse({ email, name, password });
    const parsed = mode === 'login' ? login : signup;
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the form and try again');
      return;
    }

    setBusy(true);
    try {
      const auth =
        mode === 'login' && login.success
          ? await api.login(login.data)
          : signup.success
            ? await api.signup(signup.data)
            : null;
      if (!auth) throw new ApiError(0, 'Check the form and try again');
      saveSession(auth);
      navigate(next, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={ui.page}>
      <ThemeToggle style={{ position: 'fixed', top: 12, right: 12 }} />
      <form onSubmit={submit} style={ui.card}>
        <h1 style={ui.heading}>Mirro</h1>
        <p style={ui.muted}>{mode === 'login' ? 'Sign in to your boards' : 'Create an account'}</p>

        <label style={ui.label}>
          Email
          <input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input"
          />
        </label>

        {mode === 'signup' && (
          <label style={ui.label}>
            Name
            <input
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="input"
            />
          </label>
        )}

        <label style={ui.label}>
          Password
          <input
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="input"
          />
        </label>

        {error && (
          <p role="alert" style={ui.error}>
            {error}
          </p>
        )}

        <button type="submit" disabled={busy} style={ui.primaryButton}>
          {mode === 'login' ? 'Sign in' : 'Sign up'}
        </button>

        <button
          type="button"
          style={ui.linkButton}
          onClick={() => {
            setError(null);
            setMode(mode === 'login' ? 'signup' : 'login');
          }}
        >
          {mode === 'login' ? 'No account yet? Sign up' : 'Have an account? Sign in'}
        </button>
      </form>
    </main>
  );
}
