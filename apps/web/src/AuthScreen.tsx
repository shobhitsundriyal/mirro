import { useState, type FormEvent } from 'react';
import { loginBodySchema, signupBodySchema } from '@mirro/shared';

import { api, ApiError } from './api';
import { AuthArt } from './AuthArt';
import { Logo } from './Logo';
import { navigate } from './router';
import { saveSession } from './session';
import { ThemeToggle } from './ThemeToggle';
import { ui } from './ui';

const MODES = [
  ['login', 'Sign in'],
  ['signup', 'Sign up'],
] as const;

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
    <div className="auth" style={{ fontFamily: ui.page.fontFamily }}>
      <div className="auth-art">
        <AuthArt />
      </div>
      <main className="auth-main">
        <form onSubmit={submit} className="auth-form">
          <div className="auth-logo">
            <Logo />
          </div>
          <div>
            <h1 className="auth-title">
              {mode === 'login' ? 'Welcome back' : 'Create your account'}
            </h1>
            <p className="auth-lead">
              {mode === 'login'
                ? 'Sign in to pick up where your team left off.'
                : 'You get your own workspace right away.'}
            </p>
          </div>

          <div className="segmented" role="group" aria-label="Sign in or sign up">
            {MODES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                onClick={() => {
                  setError(null);
                  setMode(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === 'signup' && (
            <label className="auth-field">
              Name
              <input
                autoComplete="name"
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="input"
              />
            </label>
          )}

          <label className="auth-field">
            Email
            <input
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="input"
            />
          </label>

          <label className="auth-field">
            Password
            <input
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              placeholder={mode === 'login' ? 'Your password' : 'Choose a password'}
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

          <button type="submit" disabled={busy} className="auth-submit">
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
      </main>
      <ThemeToggle
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          width: 40,
          height: 40,
          justifyContent: 'center',
          alignItems: 'center',
        }}
      />
    </div>
  );
}
