import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

import { api, ApiError } from './api';
import { AuthScreen } from './AuthScreen';
import { BoardList } from './BoardList';
import { BoardPage } from './board/BoardPage';
import { navigate, usePathname } from './router';
import { getSession, subscribeSession } from './session';
import { ui } from './ui';

function useSession() {
  return useSyncExternalStore(subscribeSession, getSession, getSession);
}

/** Opens a share link: signed-out visitors sign in first, then come back here. */
function ShareLinkPage({ token }: { token: string }) {
  const session = useSession();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) {
      navigate(`/login?next=${encodeURIComponent(`/s/${token}`)}`, { replace: true });
      return;
    }
    let active = true;
    api
      .joinShareLink(token)
      .then(({ boardId }) => active && navigate(`/boards/${boardId}`, { replace: true }))
      .catch((err: unknown) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Could not open this link');
      });
    return () => {
      active = false;
    };
  }, [session, token]);

  return (
    <Centered>
      {error ? (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      ) : (
        <p style={ui.muted}>Joining board…</p>
      )}
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <main style={ui.page}>{children}</main>;
}

export function App() {
  const session = useSession();
  const { pathname, search } = usePathname();
  const next = search.get('next');
  const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';

  // A signed-in user who opens the login page goes straight on.
  useEffect(() => {
    if (session && pathname === '/login') navigate(safeNext, { replace: true });
  }, [session, pathname, safeNext]);

  if (pathname === '/login') {
    return session ? null : <AuthScreen next={safeNext} />;
  }

  const shareMatch = /^\/s\/([^/]+)$/.exec(pathname);
  if (shareMatch) return <ShareLinkPage token={decodeURIComponent(shareMatch[1]!)} />;

  const boardMatch = /^\/boards\/([0-9a-f-]{36})$/i.exec(pathname);
  if (boardMatch) {
    if (!session) {
      navigate(`/login?next=${encodeURIComponent(pathname)}`, { replace: true });
      return null;
    }
    const boardId = boardMatch[1]!.toLowerCase();
    return <BoardPage key={boardId} boardId={boardId} />;
  }

  if (pathname === '/') {
    if (!session) {
      navigate('/login', { replace: true });
      return null;
    }
    return <BoardList />;
  }

  return (
    <Centered>
      <p style={ui.muted}>
        Page not found.{' '}
        <a
          href="/"
          onClick={(e) => (e.preventDefault(), navigate('/'))}
          style={{ color: '#2563eb' }}
        >
          Go to your boards
        </a>
      </p>
    </Centered>
  );
}
