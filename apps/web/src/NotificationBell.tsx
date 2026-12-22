// The notification bell: who mentioned you, and the way to the comment.
import type { Notification, NotificationsResponse } from '@mirro/shared';
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';

import { api, ApiError } from './api';
import { fullDate, timeAgo } from './board/time';
import { onLive } from './live';
import { navigate } from './router';
import { ui } from './ui';

const POLL_MS = 60_000;

function useNotifications() {
  const [data, setData] = useState<NotificationsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  // Requests are numbered so that a slow, older response never replaces a newer one.
  const sent = useRef(0);
  const applied = useRef(0);

  const refetch = useCallback(() => {
    const mine = ++sent.current;
    return api
      .notifications()
      .then((loaded) => {
        if (mine <= applied.current) return;
        applied.current = mine;
        setData(loaded);
        setFailed(false);
      })
      .catch(() => {
        // What is shown stays; only a bell that has nothing to show says so.
        if (mine === sent.current) setFailed(true);
      });
  }, []);

  useEffect(() => {
    void refetch();
    const onFocus = () => void refetch();
    window.addEventListener('focus', onFocus);
    // Not every screen has a socket to hear from.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refetch();
    }, POLL_MS);
    const off = onLive((event) => {
      if (event.type === 'notification') void refetch();
    });
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
      off();
    };
  }, [refetch]);

  /** Shows them as read at once. No ids means all. */
  const markRead = async (ids?: string[]) => {
    // Responses already on their way still say unread.
    applied.current = sent.current;
    const readAt = new Date().toISOString();
    setData((current) => {
      if (!current) return current;
      const notifications = current.notifications.map((entry) =>
        !ids || ids.includes(entry.id) ? { ...entry, readAt: entry.readAt ?? readAt } : entry,
      );
      const newly = current.notifications.filter((n) => !n.readAt && ids?.includes(n.id)).length;
      return { notifications, unread: ids ? current.unread - newly : 0 };
    });
    try {
      await api.markNotificationsRead(ids);
    } finally {
      void refetch();
    }
  };

  return { data, failed, refetch, markRead };
}

export function NotificationBell() {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState<string | null>(null);
  const { data, failed, refetch, markRead } = useNotifications();
  const unread = data?.unread ?? 0;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    // Captured, so that closing the list is all Escape does.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const show = () => {
    setOpen(!open);
    setError(null);
    setNow(Date.now());
    if (!open) void refetch();
  };

  const go = (entry: Notification) => {
    setOpen(false);
    // If this fails it simply stays unread, which the next fetch shows.
    if (!entry.readAt) markRead([entry.id]).catch(() => {});
    const { boardId, threadId } = entry.payload;
    navigate(`/boards/${boardId}?comment=${threadId}`);
  };

  return (
    <div
      ref={root}
      style={{ position: 'relative' }}
      // The board's shortcuts would otherwise act on keys pressed on these buttons.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        ref={button}
        type="button"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        title="Notifications"
        style={{ ...ui.secondaryButton, display: 'flex', alignItems: 'center', gap: 6 }}
        onClick={show}
      >
        <BellIcon />
        {unread > 0 && (
          <span aria-hidden="true" style={badgeStyle}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div id={listId} role="dialog" aria-label="Notifications" style={popoverStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <strong>Notifications</strong>
            {unread > 0 && (
              <button
                type="button"
                style={ui.linkButton}
                onClick={() => {
                  setError(null);
                  markRead().catch((err: unknown) =>
                    setError(err instanceof ApiError ? err.message : 'Could not mark them read'),
                  );
                }}
              >
                Mark all read
              </button>
            )}
          </div>
          {error && (
            <p role="alert" style={ui.error}>
              {error}
            </p>
          )}
          {!data ? (
            failed ? (
              <>
                <p role="alert" style={ui.error}>
                  Could not load notifications
                </p>
                <button type="button" style={ui.linkButton} onClick={() => void refetch()}>
                  Try again
                </button>
              </>
            ) : (
              <p style={ui.muted}>Loading…</p>
            )
          ) : data.notifications.length === 0 ? (
            <p style={ui.muted}>No notifications yet.</p>
          ) : (
            <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
              {data.notifications.map((entry) => (
                <li key={entry.id} style={{ borderTop: '1px solid var(--border-soft)' }}>
                  <button type="button" style={entryStyle} onClick={() => go(entry)}>
                    <span>
                      {!entry.readAt && <span role="img" aria-label="Unread" style={dotStyle} />}
                      <strong>{entry.payload.authorName}</strong> mentioned you on{' '}
                      <strong>{entry.payload.boardTitle}</strong>
                    </span>
                    <span style={{ color: 'var(--text-soft)' }}>{entry.payload.excerpt}</span>
                    <time
                      dateTime={entry.createdAt}
                      title={fullDate(entry.createdAt)}
                      style={{ color: 'var(--muted)', fontSize: 12 }}
                    >
                      {timeAgo(entry.createdAt, now)}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function BellIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2 8 2 8H4s2-2 2-8M10 21h4" />
    </svg>
  );
}

const badgeStyle: CSSProperties = {
  minWidth: 18,
  padding: '0 5px',
  boxSizing: 'border-box',
  borderRadius: 999,
  background: 'var(--primary-bg)',
  color: 'var(--on-color)',
  fontSize: 12,
  lineHeight: '18px',
};

const popoverStyle: CSSProperties = {
  position: 'absolute',
  right: 0,
  top: 'calc(100% + 6px)',
  zIndex: 10,
  width: 320,
  maxWidth: 'calc(100vw - 32px)',
  maxHeight: '60vh',
  overflowY: 'auto',
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 12,
  fontSize: 14,
  textAlign: 'left',
  background: 'var(--surface)',
  border: '1px solid var(--border-soft)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};

const entryStyle: CSSProperties = {
  font: 'inherit',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  width: '100%',
  padding: '8px 0',
  textAlign: 'left',
  border: 'none',
  background: 'none',
  color: 'var(--text)',
  cursor: 'pointer',
  overflowWrap: 'anywhere',
};

const dotStyle: CSSProperties = {
  display: 'inline-block',
  width: 8,
  height: 8,
  marginRight: 6,
  borderRadius: '50%',
  background: 'var(--accent)',
};
