// The board screen: loads the board, opens its session, and holds the toolbar, the properties
// panel and the keyboard shortcuts. The canvas itself is in Canvas.tsx.
import {
  OBJECT_VARIANTS,
  canEdit,
  variantSchema,
  type Board,
  type BoardObject,
  type ObjectType,
  type User,
} from '@mirro/shared';
import { useEffect, useRef, useState, type CSSProperties } from 'react';

import { api, ApiError } from '../api';
import { navigate } from '../router';
import { getSession } from '../session';
import { ui } from '../ui';
import { Canvas, type Pending, type Tool } from './Canvas';
import { duplicateObjects, moveObjects, removeObjects, updateFields } from './ops';
import { usePeers, type Peer } from './presence';
import { useBoardSession, type ConnectionStatus } from './useBoardSession';

const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: 'select', label: 'Select', key: 'v' },
  { tool: 'sticky', label: 'Sticky', key: 's' },
  { tool: 'rect', label: 'Shape', key: 'r' },
  { tool: 'ellipse', label: 'Ellipse', key: 'o' },
  { tool: 'text', label: 'Text', key: 't' },
  { tool: 'frame', label: 'Frame', key: 'f' },
  { tool: 'connector', label: 'Connect', key: 'c' },
];

const TOOL_BY_KEY = new Map(TOOLS.map((entry) => [entry.key, entry.tool]));

export function BoardPage({ boardId }: { boardId: string }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // The parent keys this component by board id, so each board starts from a clean state.
  useEffect(() => {
    let active = true;
    api
      .board(boardId)
      .then((loaded) => active && setBoard(loaded))
      .catch((err: unknown) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          navigate(`/login?next=${encodeURIComponent(`/boards/${boardId}`)}`, { replace: true });
          return;
        }
        setLoadError(err instanceof ApiError ? err.message : 'Could not open this board');
      });
    return () => {
      active = false;
    };
  }, [boardId]);

  if (loadError) {
    return (
      <main style={ui.page}>
        <div style={ui.card}>
          <p role="alert" style={ui.error}>
            {loadError}
          </p>
          <a
            href="/"
            onClick={(e) => (e.preventDefault(), navigate('/'))}
            style={{ color: '#2563eb' }}
          >
            Back to boards
          </a>
        </div>
      </main>
    );
  }
  if (!board) {
    return (
      <main style={ui.page}>
        <p style={ui.muted}>Opening board…</p>
      </main>
    );
  }
  const session = getSession();
  if (!session) {
    navigate(`/login?next=${encodeURIComponent(`/boards/${boardId}`)}`, { replace: true });
    return null;
  }
  return <BoardView board={board} user={session.user} token={session.token} />;
}

function BoardView({ board, user, token }: { board: Board; user: User; token: string }) {
  const { session, objects, status, role } = useBoardSession(board.id, token, user, board.role);
  const editable = canEdit(role);
  const peers = usePeers(session?.awareness ?? null);

  const [tool, setToolState] = useState<Tool>('select');
  const [pending, setPending] = useState<Pending | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const clipboard = useRef<BoardObject[]>([]);

  // Changing tool also cancels a half-made connector.
  const setTool = (next: Tool) => {
    setToolState(next);
    setPending(null);
  };

  // The selection can only name objects that still exist (remote deletes, undo).
  const liveSelection = selection.filter((id) => objects.some((object) => object.id === id));
  const selectedObjects = objects.filter((object) => liveSelection.includes(object.id));
  const single = selectedObjects.length === 1 ? selectedObjects[0] : undefined;

  // Shortcuts. Ignored while typing, and while the text editor is open.
  useEffect(() => {
    if (!session) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        editingId ||
        (target instanceof HTMLElement &&
          (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)))
      ) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod) {
        if (key === 'z' && !event.shiftKey) {
          event.preventDefault();
          session.undoManager.undo();
        } else if ((key === 'z' && event.shiftKey) || key === 'y') {
          event.preventDefault();
          session.undoManager.redo();
        } else if (key === 'a') {
          event.preventDefault();
          setSelection(objects.map((object) => object.id));
        } else if (key === 'c') {
          clipboard.current = selectedObjects;
        } else if (key === 'v' && editable && clipboard.current.length > 0) {
          event.preventDefault();
          const created = duplicateObjects(session.doc, clipboard.current, session.user.id, {
            x: 20,
            y: 20,
          });
          clipboard.current = clipboard.current.map((object) => ({
            ...object,
            x: object.x + 20,
            y: object.y + 20,
          }));
          setSelection(created);
        } else if (key === 'd' && editable && selectedObjects.length > 0) {
          event.preventDefault();
          setSelection(
            duplicateObjects(session.doc, selectedObjects, session.user.id, { x: 20, y: 20 }),
          );
        }
        return;
      }

      if (event.key === 'Escape') {
        setTool('select');
        setSelection([]);
        return;
      }
      if (!editable) return;

      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedObjects.length > 0) {
        event.preventDefault();
        removeObjects(
          session.doc,
          selectedObjects.map((object) => object.id),
        );
        setSelection([]);
        return;
      }

      const arrows: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const step = arrows[event.key];
      if (step && selectedObjects.length > 0) {
        event.preventDefault();
        const amount = event.shiftKey ? 10 : 1;
        const moves = selectedObjects
          .filter((object) => object.type !== 'connector')
          .map((object) => ({
            id: object.id,
            x: object.x + step[0] * amount,
            y: object.y + step[1] * amount,
          }));
        moveObjects(session.doc, moves);
        return;
      }

      const next = TOOL_BY_KEY.get(key);
      if (next && !event.altKey) setTool(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, objects, selectedObjects, editingId, editable]);

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: ui.page.fontFamily,
        color: '#1f2937',
      }}
    >
      <header style={headerStyle}>
        <a
          href="/"
          onClick={(e) => (e.preventDefault(), navigate('/'))}
          style={{ color: '#2563eb', textDecoration: 'none', fontSize: 14 }}
        >
          ← Boards
        </a>
        <strong
          style={{
            fontSize: 16,
            flex: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {board.title}
        </strong>
        {!editable && <span style={chipStyle}>View only</span>}
        <Presence peers={peers} />
      </header>

      <StatusBanner status={status} />

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {session ? (
          <Canvas
            session={session}
            objects={objects}
            peers={peers}
            editable={editable}
            tool={editable ? tool : 'select'}
            onToolDone={() => setTool('select')}
            pending={pending}
            onPendingChange={setPending}
            selection={liveSelection}
            onSelectionChange={setSelection}
            editingId={editingId}
            onEditingChange={setEditingId}
          />
        ) : (
          <p style={{ ...ui.muted, padding: 16 }}>Connecting to the board…</p>
        )}

        {editable && (
          <nav aria-label="Tools" style={toolbarStyle}>
            {TOOLS.map((entry) => (
              <button
                key={entry.tool}
                type="button"
                aria-pressed={tool === entry.tool}
                title={`${entry.label} (${entry.key.toUpperCase()})`}
                onClick={() => setTool(entry.tool)}
                style={{
                  ...ui.secondaryButton,
                  background: tool === entry.tool ? '#dbeafe' : '#ffffff',
                  borderColor: tool === entry.tool ? '#2563eb' : '#d1d5db',
                  color: tool === entry.tool ? '#1d4ed8' : '#374151',
                }}
              >
                {entry.label} <span style={{ color: '#9ca3af' }}>{entry.key.toUpperCase()}</span>
              </button>
            ))}
          </nav>
        )}

        {editable && single && (
          <PropertiesPanel
            object={single}
            onVariant={(variant) => {
              const parsed = variantSchema.safeParse(variant);
              if (parsed.success && session)
                updateFields(session.doc, single.id, { variant: parsed.data });
            }}
            onDelete={() => {
              if (!session) return;
              removeObjects(session.doc, [single.id]);
              setSelection([]);
            }}
          />
        )}
      </div>
    </div>
  );
}

function Presence({ peers }: { peers: Peer[] }) {
  const others = peers.filter((peer) => !peer.isSelf);
  return (
    <div
      style={{ display: 'flex', alignItems: 'center', gap: 4 }}
      aria-label="People on this board"
    >
      {peers.map((peer) => (
        <span
          key={peer.clientId}
          title={peer.isSelf ? `${peer.name} (you)` : peer.name}
          style={{
            width: 26,
            height: 26,
            borderRadius: '50%',
            background: peer.color,
            color: '#ffffff',
            fontSize: 12,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: peer.isSelf ? '2px solid #1f2937' : '2px solid #ffffff',
          }}
        >
          {peer.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
      {others.length === 0 && <span style={{ color: '#6b7280', fontSize: 13 }}>Only you</span>}
    </div>
  );
}

function StatusBanner({ status }: { status: ConnectionStatus }) {
  if (status === 'online' || status === 'connecting') return null;
  if (status === 'denied') {
    return (
      <div role="alert" style={{ ...bannerStyle, background: '#fee2e2', color: '#991b1b' }}>
        You no longer have access to this board.
      </div>
    );
  }
  return (
    <div role="status" style={{ ...bannerStyle, background: '#fef3c7', color: '#92400e' }}>
      Offline — changes saved locally and will sync when you reconnect.
    </div>
  );
}

function PropertiesPanel({
  object,
  onVariant,
  onDelete,
}: {
  object: BoardObject;
  onVariant: (variant: string) => void;
  onDelete: () => void;
}) {
  const type = object.type as ObjectType;
  const variants: readonly string[] = OBJECT_VARIANTS[type];
  return (
    <aside aria-label="Properties" style={panelStyle}>
      <strong style={{ textTransform: 'capitalize' }}>{type}</strong>
      {variants.length > 1 && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          Style
          <select
            value={object.variant}
            onChange={(event) => onVariant(event.target.value)}
            style={ui.input}
          >
            {variants.map((variant) => (
              <option key={variant} value={variant}>
                {variant}
              </option>
            ))}
          </select>
        </label>
      )}
      <span style={ui.muted}>Double-click or press Enter to edit text</span>
      <button type="button" style={{ ...ui.secondaryButton, color: '#b91c1c' }} onClick={onDelete}>
        Delete
      </button>
    </aside>
  );
}

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 16,
  padding: '8px 14px',
  background: '#ffffff',
  borderBottom: '1px solid #e5e7eb',
};

const chipStyle: CSSProperties = {
  fontSize: 12,
  padding: '3px 8px',
  borderRadius: 999,
  background: '#f3f4f6',
  color: '#374151',
};

const bannerStyle: CSSProperties = {
  padding: '6px 14px',
  fontSize: 14,
};

const toolbarStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  bottom: 16,
  transform: 'translateX(-50%)',
  display: 'flex',
  gap: 6,
  padding: 6,
  background: '#ffffff',
  borderRadius: 10,
  boxShadow: '0 2px 10px rgba(15, 23, 42, 0.15)',
};

const panelStyle: CSSProperties = {
  position: 'absolute',
  right: 16,
  top: 16,
  width: 180,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 12,
  background: '#ffffff',
  borderRadius: 10,
  boxShadow: '0 2px 10px rgba(15, 23, 42, 0.15)',
};
