// Version history: the panel beside the canvas, the banner over a preview, and the message
// after a restore. The state behind them is in useVersionHistory.ts.
import { createVersionBodySchema, type Version } from '@mirro/shared';
import { useEffect, useId, useState, type CSSProperties, type FormEvent } from 'react';

import { api, ApiError } from '../api';
import { ui } from '../ui';
import { fullDate, timeAgo } from './time';
import { versionName, type Notice, type VersionHistory } from './useVersionHistory';

const NOTICE_MS = 10_000;

const messageOf = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.message : fallback;

export function HistoryPanel({ boardId, history }: { boardId: string; history: VersionHistory }) {
  const titleId = useId();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now);
  const { revision, preview, loadingId, restoring, error } = history;

  useEffect(() => {
    let active = true;
    api
      .versions(boardId)
      .then((loaded) => {
        if (!active) return;
        setVersions(loaded);
        setLoadError(null);
        setNow(Date.now());
      })
      .catch((err: unknown) => {
        if (active) setLoadError(messageOf(err, 'Could not load the version history'));
      });
    return () => {
      active = false;
    };
  }, [boardId, attempt, revision]);

  // Keeps "5 min ago" true while the panel stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <aside aria-labelledby={titleId} style={panelStyle}>
      <h2 id={titleId} style={{ margin: 0, fontSize: 16 }}>
        Version history
      </h2>
      <SaveVersion boardId={boardId} onSaved={() => setAttempt((value) => value + 1)} />
      {error && (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      )}
      {loadError && (
        <>
          <p role="alert" style={ui.error}>
            {loadError}
          </p>
          <button
            type="button"
            style={ui.linkButton}
            onClick={() => {
              setLoadError(null);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </button>
        </>
      )}
      {!versions ? (
        !loadError && <p style={ui.muted}>Loading…</p>
      ) : versions.length === 0 ? (
        <p style={ui.muted}>
          No versions yet. The board is saved here automatically while people edit it.
        </p>
      ) : (
        <ul style={listStyle}>
          {versions.map((version) => {
            const shown = preview?.version.id === version.id;
            return (
              <li key={version.id}>
                <button
                  type="button"
                  aria-current={shown || undefined}
                  aria-busy={loadingId === version.id}
                  disabled={restoring}
                  onClick={() => history.choose(version)}
                  style={{
                    ...itemStyle,
                    ...(shown && {
                      borderColor: 'var(--accent)',
                      background: 'var(--pressed-bg)',
                      color: 'var(--pressed-text)',
                    }),
                  }}
                >
                  <span style={{ overflowWrap: 'anywhere' }}>{versionName(version)}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                    {version.createdBy && `${version.createdBy.name} · `}
                    <time dateTime={version.createdAt} title={fullDate(version.createdAt)}>
                      {timeAgo(version.createdAt, now)}
                    </time>
                    {loadingId === version.id && ' · Loading…'}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

function SaveVersion({ boardId, onSaved }: { boardId: string; onSaved: () => void }) {
  const [label, setLabel] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = createVersionBodySchema.safeParse({ label });
    if (!body.success) {
      setError('Enter a name of up to 100 characters');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.saveVersion(boardId, body.data);
      setLabel('');
      onSaved();
    } catch (err) {
      setError(messageOf(err, 'Could not save this version'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate onSubmit={submit} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <input
        className="input"
        aria-label="Version name"
        placeholder="Name this version"
        maxLength={100}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        style={{ flex: '1 1 140px', minWidth: 0 }}
      />
      <button type="submit" style={ui.secondaryButton} disabled={saving || !label.trim()}>
        Save version
      </button>
      {error && (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      )}
    </form>
  );
}

export function PreviewBanner({
  version,
  canRestore,
  restoring,
  onRestore,
  onBack,
}: {
  version: Version;
  canRestore: boolean;
  restoring: boolean;
  onRestore: () => void;
  onBack: () => void;
}) {
  return (
    <div role="region" aria-label="Version preview" style={bannerStyle}>
      <span role="status" style={{ flex: '1 1 200px', overflowWrap: 'anywhere' }}>
        Preview of <strong>{versionName(version)}</strong>, saved {fullDate(version.createdAt)}
      </span>
      <button
        type="button"
        style={{ ...ui.primaryButton, fontSize: 14, padding: '6px 12px' }}
        disabled={!canRestore}
        onClick={onRestore}
      >
        {restoring ? 'Restoring…' : 'Restore this version'}
      </button>
      <button type="button" style={ui.secondaryButton} onClick={onBack}>
        Back to the board
      </button>
    </div>
  );
}

export function RestoreNotice({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const { session, item } = notice;
  const { undoManager } = session;

  useEffect(() => {
    const timer = window.setTimeout(onDismiss, NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [onDismiss]);

  // Any change to the undo stack means Undo would no longer take back the restore.
  useEffect(() => {
    if (!item) return;
    const events = [
      'stack-item-added',
      'stack-item-updated',
      'stack-item-popped',
      'stack-cleared',
    ] as const;
    for (const name of events) undoManager.on(name, onDismiss);
    if (undoManager.undoStack.at(-1) !== item) onDismiss();
    return () => {
      for (const name of events) undoManager.off(name, onDismiss);
    };
  }, [undoManager, item, onDismiss]);

  return (
    <div style={noticeStyle}>
      <span role="status">
        {item ? 'Version restored' : 'The board already matches this version'}
      </span>
      {item && (
        <button
          type="button"
          style={ui.secondaryButton}
          onClick={() => {
            if (undoManager.undoStack.at(-1) === item) undoManager.undo();
            onDismiss();
          }}
        >
          Undo
        </button>
      )}
      <button type="button" style={ui.secondaryButton} onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

const panelStyle: CSSProperties = {
  flex: '0 0 300px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 14,
  boxSizing: 'border-box',
  overflowY: 'auto',
  background: 'var(--surface)',
  borderLeft: '1px solid var(--border-soft)',
};

const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  margin: 0,
  padding: 0,
  listStyle: 'none',
};

const itemStyle: CSSProperties = {
  ...ui.secondaryButton,
  width: '100%',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 2,
  textAlign: 'left',
};

const bannerStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 8,
  padding: '8px 14px',
  fontSize: 14,
  background: 'var(--warning-bg)',
  color: 'var(--warning-text)',
};

const noticeStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  top: 16,
  transform: 'translateX(-50%)',
  width: 'max-content',
  maxWidth: 'calc(100% - 32px)',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 10,
  padding: '8px 12px',
  fontSize: 14,
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};
