import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import {
  hasRole,
  MAX_BOARDS_PER_WORKSPACE,
  nameSchema,
  titleSchema,
  type Board,
  type Workspace,
} from '@mirro/shared';

import { api, ApiError } from './api';
import { NOTE_COLORS } from './board-cover';
import { deleteLocalCopy, localCopyName } from './board/local-copy';
import { ShareDialog } from './board/ShareDialog';
import { BoardCard } from './BoardCard';
import { HealthChip } from './HealthChip';
import { Logo } from './Logo';
import { NotificationBell } from './NotificationBell';
import { navigate } from './router';
import { clearSession, getSession } from './session';
import { ThemeToggle } from './ThemeToggle';
import { ui } from './ui';

// Remembered per user, so a shared computer does not mix up two accounts.
const rememberKey = (userId: string) => `mirro.workspace:${userId}`;

function readRemembered(userId: string): string | null {
  try {
    return window.localStorage.getItem(rememberKey(userId));
  } catch {
    // Storage can be blocked; the default workspace is used instead.
    return null;
  }
}

function remember(userId: string, workspaceId: string): void {
  try {
    window.localStorage.setItem(rememberKey(userId), workspaceId);
  } catch {
    // Not saved, so the choice lasts for this page load only.
  }
}

const iconButton: CSSProperties = {
  width: 44,
  height: 44,
  justifyContent: 'center',
  alignItems: 'center',
  border: 'none',
  background: 'transparent',
  color: 'var(--text)',
};

export function BoardList() {
  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [boards, setBoards] = useState<Board[] | null>(null);
  const [title, setTitle] = useState('');
  const [creatingBoard, setCreatingBoard] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const user = getSession()?.user;

  const selected = workspaces?.find((w) => w.id === selectedId) ?? null;
  const canCreate = selected !== null && hasRole(selected.role, 'editor');
  const memberIds = new Set(workspaces?.map((w) => w.id));
  const boardsHere = boards?.filter((b) => b.workspaceId === selectedId) ?? null;
  // The server refuses more, so the form is not offered. False until the boards have loaded.
  const isFull = (boardsHere?.length ?? 0) >= MAX_BOARDS_PER_WORKSPACE;
  // Boards from workspaces the user only has board access to.
  const shared = boards?.filter((b) => !memberIds.has(b.workspaceId)) ?? [];

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [loadedWorkspaces, loadedBoards] = await Promise.all([
          api.workspaces(),
          api.boards(),
        ]);
        if (!active) return;
        const userId = getSession()?.user.id;
        const remembered = userId ? readRemembered(userId) : null;
        const chosen =
          loadedWorkspaces.find((w) => w.id === remembered) ??
          loadedWorkspaces.find((w) => w.isDefault) ??
          loadedWorkspaces[0] ??
          null;
        setWorkspaces(loadedWorkspaces);
        setBoards(loadedBoards);
        setSelectedId(chosen?.id ?? null);
      } catch (err) {
        if (active) setError(err instanceof ApiError ? err.message : 'Could not load boards');
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  function selectWorkspace(workspaceId: string) {
    setSelectedId(workspaceId);
    const userId = getSession()?.user.id;
    if (userId) remember(userId, workspaceId);
  }

  async function createWorkspace(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = nameSchema.safeParse(newName);
    if (!parsed.success) {
      setError('Give the workspace a name');
      return;
    }
    setCreatingWorkspace(true);
    try {
      const workspace = await api.createWorkspace({ name: parsed.data });
      setWorkspaces((prev) => [...(prev ?? []), workspace]);
      selectWorkspace(workspace.id);
      setNewName('');
      setNewOpen(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the workspace');
    } finally {
      setCreatingWorkspace(false);
    }
  }

  async function createBoard(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = titleSchema.safeParse(title);
    if (!parsed.success || !selected) {
      setError(parsed.success ? 'No workspace to create the board in' : 'Give the board a title');
      return;
    }
    setCreatingBoard(true);
    try {
      const board = await api.createBoard({ workspaceId: selected.id, title: parsed.data });
      navigate(`/boards/${board.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the board');
    } finally {
      setCreatingBoard(false);
    }
  }

  function removeBoard(boardId: string) {
    setBoards((prev) => prev?.filter((b) => b.id !== boardId) ?? null);
    if (user) void deleteLocalCopy(localCopyName(user.id, boardId));
  }

  return (
    <div className="boards" style={{ fontFamily: ui.page.fontFamily }}>
      <nav className="side" aria-label="Workspaces">
        <div className="side-logo">
          <Logo />
        </div>

        {workspaces && (
          <>
            <p className="side-label">Workspaces</p>
            <ul className="ws-list">
              {workspaces.map((w, index) => (
                <li key={w.id}>
                  <button
                    type="button"
                    className="side-button"
                    aria-current={w.id === selectedId ? 'true' : undefined}
                    onClick={() => selectWorkspace(w.id)}
                  >
                    <span
                      aria-hidden="true"
                      className="ws-square"
                      style={{ background: NOTE_COLORS[index % NOTE_COLORS.length] }}
                    />
                    <span className="ws-name">{w.name}</span>
                    {w.isDefault && <span className="ws-default">(default)</span>}
                  </button>
                </li>
              ))}
            </ul>
            <select
              aria-label="Workspace"
              className="input ws-select"
              value={selectedId ?? ''}
              onChange={(e) => selectWorkspace(e.target.value)}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.isDefault ? `${w.name} (default)` : w.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="side-button ws-new"
              aria-expanded={newOpen}
              onClick={() => setNewOpen(!newOpen)}
            >
              <Icon path="M12 5v14M5 12h14" />
              New workspace
            </button>
            {newOpen && (
              <form className="ws-form" onSubmit={createWorkspace}>
                <input
                  aria-label="New workspace name"
                  placeholder="Workspace name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="input"
                />
                <button
                  type="submit"
                  disabled={creatingWorkspace}
                  className="side-button side-button-solid"
                >
                  Create
                </button>
                <button type="button" className="side-button" onClick={() => setNewOpen(false)}>
                  Cancel
                </button>
              </form>
            )}
          </>
        )}

        <div className="side-user">
          {user && (
            <>
              <span aria-hidden="true" className="avatar">
                {[...user.name][0]?.toUpperCase()}
              </span>
              <span className="side-name">{user.name}</span>
            </>
          )}
          <button
            type="button"
            className="side-button side-signout"
            onClick={() => {
              clearSession();
              navigate('/login', { replace: true });
            }}
          >
            Sign out
          </button>
        </div>
      </nav>

      <main className="boards-main">
        <header className="boards-header">
          <div className="boards-heading">
            <h1>{selected?.name ?? 'Your boards'}</h1>
            {selected && boardsHere && (
              <p>
                {boardsHere.length} of {MAX_BOARDS_PER_WORKSPACE} boards used
              </p>
            )}
          </div>
          {selected?.role === 'owner' && (
            <button type="button" className="members-button" onClick={() => setMembersOpen(true)}>
              <Icon path="M3 20a6 6 0 0 1 12 0M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M17 14a5 5 0 0 1 4 6M16 4.5a3.5 3.5 0 0 1 0 6" />
              Members
            </button>
          )}
          <div className="bell-slot">
            <NotificationBell />
          </div>
          <ThemeToggle style={iconButton} />
        </header>

        {selected && !canCreate && (
          <p style={ui.muted}>You can only view boards in this workspace.</p>
        )}
        {selected && canCreate && isFull && (
          <p style={ui.muted}>
            This workspace has reached its limit of {MAX_BOARDS_PER_WORKSPACE} boards.
          </p>
        )}

        {error && (
          <p role="alert" style={ui.error}>
            {error}
          </p>
        )}

        {boards === null && !error && <p style={ui.muted}>Loading…</p>}

        <ul className="card-grid">
          {canCreate && !isFull && (
            <li className="new-card">
              <form onSubmit={createBoard}>
                <h2>Start a new board</h2>
                <input
                  aria-label="New board title"
                  placeholder="Board title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <button type="submit" disabled={creatingBoard}>
                  Create board
                </button>
              </form>
            </li>
          )}
          {boardsHere?.map((board) => (
            <BoardCard key={board.id} board={board} onDeleted={removeBoard} />
          ))}
        </ul>

        {boardsHere?.length === 0 && (
          <p style={ui.muted}>
            {canCreate ? 'No boards yet. Create one above.' : 'No boards yet.'}
          </p>
        )}

        {shared.length > 0 && (
          <>
            <h2 className="shared-title">Shared with you</h2>
            <ul className="card-grid">
              {shared.map((board) => (
                <BoardCard key={board.id} board={board} onDeleted={removeBoard} />
              ))}
            </ul>
          </>
        )}

        <div className="health-slot">
          <HealthChip />
        </div>
      </main>

      {membersOpen && selected && user && (
        <ShareDialog
          scope={{ kind: 'workspace', id: selected.id }}
          userId={user.id}
          onClose={() => setMembersOpen(false)}
        />
      )}
    </div>
  );
}

function Icon({ path }: { path: string }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}
