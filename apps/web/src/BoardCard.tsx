// One board on the boards page. Its owner can delete it, after confirming in the same card.
import type { Board } from '@mirro/shared';
import { useEffect, useRef, useState } from 'react';

import { api, ApiError } from './api';
import { BoardCover } from './BoardCover';
import { navigate } from './router';
import { ui } from './ui';

/** "18 Dec", with the year when it is not this one. */
function createdOn(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

export function BoardCard({
  board,
  onDeleted,
}: {
  board: Board;
  onDeleted: (boardId: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);

  // Cancel is the safe default, also after a failure, as disabling the buttons dropped the focus.
  useEffect(() => {
    if (confirming && !deleting) cancelRef.current?.focus();
    if (!confirming && cancelled.current) {
      cancelled.current = false;
      triggerRef.current?.focus();
    }
  }, [confirming, deleting]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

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
        className="card"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !deleting) cancel();
        }}
      >
        <BoardCover boardId={board.id} />
        <div className="card-confirm">
          <p>Delete “{board.title}” for everyone? This cannot be undone.</p>
          <button
            type="button"
            className="card-action card-danger"
            disabled={deleting}
            onClick={deleteBoard}
          >
            Delete
          </button>
          <button
            ref={cancelRef}
            type="button"
            className="card-action"
            disabled={deleting}
            onClick={cancel}
          >
            Cancel
          </button>
          {error && (
            <p role="alert" style={ui.error}>
              {error}
            </p>
          )}
        </div>
      </li>
    );
  }

  const owner = board.role === 'owner';
  const href = `/boards/${board.id}`;

  return (
    <li className="card">
      <a
        className="card-link"
        href={href}
        onClick={(e) => {
          // A modified click is left to the browser, which opens a new tab or window.
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          navigate(href);
        }}
      >
        <BoardCover boardId={board.id} />
        <span className={owner ? 'card-text card-text-menu' : 'card-text'}>
          <strong className="card-title">{board.title}</strong>
          <span className="card-meta">
            Created {createdOn(board.createdAt)} · <span className="card-role">{board.role}</span>
          </span>
        </span>
      </a>
      {owner && (
        <div
          ref={menuRef}
          className="card-menu"
          // Tabbing away closes it.
          onBlur={(e) => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenuOpen(false);
          }}
        >
          <button
            ref={triggerRef}
            type="button"
            className="card-more"
            aria-label={`Options for ${board.title}`}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <span aria-hidden="true">•••</span>
          </button>
          {menuOpen && (
            <div className="card-popover">
              <button
                type="button"
                className="card-action card-danger"
                onClick={() => {
                  setMenuOpen(false);
                  setConfirming(true);
                }}
              >
                Delete
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
