import { useEffect, useState, type FormEvent } from 'react';
import { titleSchema, type Board, type Workspace } from '@mirro/shared';

import { api, ApiError } from './api';
import { HealthChip } from './HealthChip';
import { navigate } from './router';
import { clearSession, getSession } from './session';
import { ui } from './ui';

export function BoardList() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const user = getSession()?.user;

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const workspaces = await api.workspaces();
        const first = workspaces[0] ?? null;
        if (!active) return;
        setWorkspace(first);
        setBoards(await api.boards(first?.id));
      } catch (err) {
        if (active) setError(err instanceof ApiError ? err.message : 'Could not load boards');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  async function createBoard(event: FormEvent) {
    event.preventDefault();
    const parsed = titleSchema.safeParse(title);
    if (!parsed.success || !workspace) {
      setError(parsed.success ? 'No workspace to create the board in' : 'Give the board a title');
      return;
    }
    try {
      const board = await api.createBoard({ workspaceId: workspace.id, title: parsed.data });
      navigate(`/boards/${board.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the board');
    }
  }

  return (
    <main style={{ ...ui.page, alignItems: 'flex-start' }}>
      <div
        style={{ width: '100%', maxWidth: 640, display: 'flex', flexDirection: 'column', gap: 16 }}
      >
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h1 style={ui.heading}>Your boards</h1>
            <p style={ui.muted}>{user ? `Signed in as ${user.name}` : ''}</p>
          </div>
          <button
            type="button"
            style={ui.secondaryButton}
            onClick={() => {
              clearSession();
              navigate('/login', { replace: true });
            }}
          >
            Sign out
          </button>
        </header>

        <form onSubmit={createBoard} style={{ display: 'flex', gap: 8 }}>
          <input
            aria-label="New board title"
            placeholder="New board title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            style={{ ...ui.input, flex: 1 }}
          />
          <button type="submit" style={ui.primaryButton}>
            Create board
          </button>
        </form>

        {error && (
          <p role="alert" style={ui.error}>
            {error}
          </p>
        )}

        {boards === null && !error && <p style={ui.muted}>Loading…</p>}
        {boards?.length === 0 && <p style={ui.muted}>No boards yet. Create one above.</p>}

        <ul
          style={{
            listStyle: 'none',
            padding: 0,
            margin: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {boards?.map((board) => (
            <li key={board.id}>
              <a
                href={`/boards/${board.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(`/boards/${board.id}`);
                }}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '12px 14px',
                  background: '#ffffff',
                  borderRadius: 8,
                  color: '#1f2937',
                  textDecoration: 'none',
                  boxShadow: '0 1px 3px rgba(15, 23, 42, 0.1)',
                  fontFamily: ui.page.fontFamily,
                }}
              >
                <span>{board.title}</span>
                <span style={ui.muted}>{board.role}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
      <HealthChip />
    </main>
  );
}
