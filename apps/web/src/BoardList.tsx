import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  hasRole,
  MAX_BOARDS_PER_WORKSPACE,
  nameSchema,
  titleSchema,
  type Board,
  type Workspace,
} from '@mirro/shared';

import { api, ApiError } from './api';
import { deleteLocalCopy, localCopyName } from './board/local-copy';
import { ShareDialog } from './board/ShareDialog';
import { HealthChip } from './HealthChip';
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
    <main style={{ ...ui.page, alignItems: 'flex-start', height: '100%', overflowY: 'auto' }}>
      <div
        style={{ width: '100%', maxWidth: 640, display: 'flex', flexDirection: 'column', gap: 16 }}
      >
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h1 style={ui.heading}>Your boards</h1>
            <p style={ui.muted}>{user ? `Signed in as ${user.name}` : ''}</p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <NotificationBell />
            <ThemeToggle />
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
          </div>
        </header>

        {workspaces && (
          <div style={{ display: 'flex', gap: 8 }}>
            <select
              aria-label="Workspace"
              className="input"
              value={selectedId ?? ''}
              onChange={(e) => selectWorkspace(e.target.value)}
              style={{ flex: 1 }}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.isDefault ? `${w.name} (default)` : w.name}
                </option>
              ))}
            </select>
            <button type="button" style={ui.secondaryButton} onClick={() => setNewOpen(!newOpen)}>
              New workspace
            </button>
            {selected?.role === 'owner' && (
              <button type="button" style={ui.secondaryButton} onClick={() => setMembersOpen(true)}>
                Members
              </button>
            )}
          </div>
        )}

        {newOpen && (
          <form onSubmit={createWorkspace} style={{ display: 'flex', gap: 8 }}>
            <input
              aria-label="New workspace name"
              placeholder="Workspace name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="input"
              style={{ flex: 1 }}
            />
            <button type="submit" disabled={creatingWorkspace} style={ui.primaryButton}>
              Create
            </button>
            <button type="button" style={ui.secondaryButton} onClick={() => setNewOpen(false)}>
              Cancel
            </button>
          </form>
        )}

        {selected &&
          (!canCreate ? (
            <p style={ui.muted}>You can only view boards in this workspace.</p>
          ) : isFull ? (
            <p style={ui.muted}>
              This workspace has reached its limit of {MAX_BOARDS_PER_WORKSPACE} boards.
            </p>
          ) : (
            <form onSubmit={createBoard} style={{ display: 'flex', gap: 8 }}>
              <input
                aria-label="New board title"
                placeholder="New board title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="input"
                style={{ flex: 1 }}
              />
              <button type="submit" disabled={creatingBoard} style={ui.primaryButton}>
                Create board
              </button>
            </form>
          ))}

        {error && (
          <p role="alert" style={ui.error}>
            {error}
          </p>
        )}

        {boards === null && !error && <p style={ui.muted}>Loading…</p>}
        {boardsHere?.length === 0 && (
          <p style={ui.muted}>
            {canCreate ? 'No boards yet. Create one above.' : 'No boards yet.'}
          </p>
        )}

        <BoardLinks boards={boardsHere ?? []} onDeleted={removeBoard} />

        {shared.length > 0 && (
          <>
            <h2 style={{ margin: 0, fontSize: 16 }}>Shared with you</h2>
            <BoardLinks boards={shared} onDeleted={removeBoard} />
          </>
        )}
      </div>
      {membersOpen && selected && user && (
        <ShareDialog
          scope={{ kind: 'workspace', id: selected.id }}
          userId={user.id}
          onClose={() => setMembersOpen(false)}
        />
      )}
      <HealthChip />
    </main>
  );
}

function BoardLinks({
  boards,
  onDeleted,
}: {
  boards: Board[];
  onDeleted: (boardId: string) => void;
}) {
  return (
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
      {boards.map((board) => (
        <BoardRow key={board.id} board={board} onDeleted={onDeleted} />
      ))}
    </ul>
  );
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  background: 'var(--surface)',
  borderRadius: 8,
  boxShadow: 'var(--shadow-row)',
  fontFamily: ui.page.fontFamily,
};

const dangerButton: CSSProperties = { ...ui.secondaryButton, color: 'var(--danger)' };

/** A link to a board. Its owner can delete it, after confirming in the same row. */
function BoardRow({ board, onDeleted }: { board: Board; onDeleted: (boardId: string) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);

  // Cancel is the safe default, also after a failure, as disabling the buttons dropped the focus.
  useEffect(() => {
    if (confirming && !deleting) cancelRef.current?.focus();
    if (!confirming && cancelled.current) {
      cancelled.current = false;
      deleteRef.current?.focus();
    }
  }, [confirming, deleting]);

  function cancel() {
    cancelled.current = true;
    setConfirming(false);
    setError(null);
  }

  async function deleteBoard() {
    setError(null);
    setDeleting(true);
    try {
      await api.deleteBoard(board.id);
    } catch (err) {
      // A 404 means it is already gone, which is what was asked for.
      if (!(err instanceof ApiError && err.status === 404)) {
        setError(err instanceof ApiError ? err.message : 'Could not delete the board');
        setDeleting(false);
        return;
      }
    }
    onDeleted(board.id);
  }

  if (confirming) {
    return (
      <li
        style={{ ...rowStyle, flexWrap: 'wrap', gap: 8, padding: '8px 8px 8px 14px' }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !deleting) cancel();
        }}
      >
        <span style={{ flex: 1, minWidth: 200 }}>
          Delete “{board.title}” for everyone? This cannot be undone.
        </span>
        <button type="button" disabled={deleting} style={dangerButton} onClick={deleteBoard}>
          Delete
        </button>
        <button
          ref={cancelRef}
          type="button"
          disabled={deleting}
          style={ui.secondaryButton}
          onClick={cancel}
        >
          Cancel
        </button>
        {error && (
          <p role="alert" style={{ ...ui.error, width: '100%' }}>
            {error}
          </p>
        )}
      </li>
    );
  }

  return (
    <li style={rowStyle}>
      <a
        href={`/boards/${board.id}`}
        onClick={(e) => {
          e.preventDefault();
          navigate(`/boards/${board.id}`);
        }}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          justifyContent: 'space-between',
          gap: 8,
          padding: '12px 14px',
          borderRadius: 8,
          color: 'var(--text)',
          textDecoration: 'none',
        }}
      >
        <span>{board.title}</span>
        <span style={ui.muted}>{board.role}</span>
      </a>
      {board.role === 'owner' && (
        <button
          ref={deleteRef}
          type="button"
          aria-label={`Delete ${board.title}`}
          style={{ ...dangerButton, marginRight: 8 }}
          onClick={() => setConfirming(true)}
        >
          Delete
        </button>
      )}
    </li>
  );
}
