// The board screen: loads the board, opens its session, and holds the toolbar, the properties
// panel and the keyboard shortcuts. The canvas itself is in Canvas.tsx.
import {
  OBJECT_VARIANTS,
  canEdit,
  listObjects,
  variantSchema,
  type Board,
  type BoardObject,
  type ObjectType,
  type ReorderDirection,
  type User,
} from '@mirro/shared';
import { useEffect, useRef, useState, type CSSProperties } from 'react';

import { api, ApiError } from '../api';
import { navigate, Redirect } from '../router';
import { getSession } from '../session';
import { ThemeToggle } from '../ThemeToggle';
import { ui } from '../ui';
import { Canvas, type Pen, type Pending, type Tool } from './Canvas';
import { centreOf } from './geometry';
import {
  arrangeObjects,
  duplicateObjects,
  frameAt,
  looseInside,
  moveObjects,
  movingSet,
  removeObjects,
  setParents,
  updateFields,
} from './ops';
import { DEFAULT_PEN_COLOR } from './palette';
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
  { tool: 'draw', label: 'Pen', key: 'p' },
];

const TOOL_BY_KEY = new Map(TOOLS.map((entry) => [entry.key, entry.tool]));

const ARRANGE: { direction: ReorderDirection; label: string; key: string }[] = [
  { direction: 'front', label: 'Bring to front', key: 'Shift+]' },
  { direction: 'forward', label: 'Bring forward', key: ']' },
  { direction: 'backward', label: 'Send backward', key: '[' },
  { direction: 'back', label: 'Send to back', key: 'Shift+[' },
];

const ARRANGE_BY_KEY: Record<string, ReorderDirection> = {
  '}': 'front',
  ']': 'forward',
  '[': 'backward',
  '{': 'back',
};

const PEN_COLORS = [
  { name: 'Black', value: DEFAULT_PEN_COLOR },
  { name: 'Red', value: '#dc2626' },
  { name: 'Orange', value: '#ea580c' },
  { name: 'Green', value: '#16a34a' },
  { name: 'Blue', value: '#2563eb' },
  { name: 'Purple', value: '#7c3aed' },
];

const PEN_SIZES: { variant: Pen['variant']; label: string }[] = [
  { variant: 'thin', label: 'Thin' },
  { variant: 'default', label: 'Medium' },
  { variant: 'thick', label: 'Thick' },
  { variant: 'marker', label: 'Marker' },
];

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
        // The API client has signed us out, and App redirects to sign-in.
        if (err instanceof ApiError && err.status === 401) return;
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
            style={{ color: 'var(--accent)' }}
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
    return <Redirect to={`/login?next=${encodeURIComponent(`/boards/${boardId}`)}`} />;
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
  const [pen, setPen] = useState<Pen>({ color: PEN_COLORS[0]!.value, variant: 'default' });
  const clipboard = useRef<BoardObject[]>([]);

  // Changing tool also cancels a half-made connector. The pen starts with nothing selected.
  const setTool = (next: Tool) => {
    setToolState(next);
    setPending(null);
    if (next === 'draw') setSelection([]);
  };

  // The selection can only name objects that still exist (remote deletes, undo).
  const liveSelection = selection.filter((id) => objects.some((object) => object.id === id));
  const selectedObjects = objects.filter((object) => liveSelection.includes(object.id));
  /** Runs one edit as its own undo step. */
  const step = (edit: () => void) => {
    session?.undoManager.stopCapturing();
    edit();
    session?.undoManager.stopCapturing();
  };

  const arrange = (direction: ReorderDirection) => {
    if (session) step(() => arrangeObjects(session.doc, liveSelection, direction));
  };

  const deleteSelection = () => {
    if (!session) return;
    removeObjects(session.doc, liveSelection);
    setSelection([]);
  };

  // Shortcuts. Ignored while typing, and while the text editor is open.
  useEffect(() => {
    if (!session) return;
    // Read from the doc at keypress time: the rendered snapshot lags by up to a frame, so
    // quick key presses would all start from the same old positions.
    const liveSelected = () =>
      listObjects(session.doc).filter((object) => selection.includes(object.id));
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
          clipboard.current = liveSelected();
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
            duplicateObjects(session.doc, liveSelected(), session.user.id, { x: 20, y: 20 }),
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
        deleteSelection();
        return;
      }

      const direction = ARRANGE_BY_KEY[event.key];
      if (direction && selectedObjects.length > 0) {
        event.preventDefault();
        arrange(direction);
        return;
      }

      const arrows: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const offset = arrows[event.key];
      if (offset && selectedObjects.length > 0) {
        event.preventDefault();
        const amount = event.shiftKey ? 10 : 1;
        const all = listObjects(session.doc);
        const moving = new Set(movingSet(all, selection));
        const moves = all
          .filter((object) => moving.has(object.id) && object.type !== 'connector')
          .map((object) => ({
            id: object.id,
            x: object.x + offset[0] * amount,
            y: object.y + offset[1] * amount,
          }));
        moveObjects(session.doc, moves);
        return;
      }

      const next = TOOL_BY_KEY.get(key);
      if (next && !event.altKey) setTool(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: ui.page.fontFamily,
        color: 'var(--text)',
      }}
    >
      <header style={headerStyle}>
        <a
          href="/"
          onClick={(e) => (e.preventDefault(), navigate('/'))}
          style={{ color: 'var(--accent)', textDecoration: 'none', fontSize: 14 }}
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
        <ThemeToggle />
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
            pen={pen}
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

        {editable && tool === 'draw' && <PenBar pen={pen} onChange={setPen} />}

        {editable && (
          <nav aria-label="Tools" style={toolbarStyle}>
            {TOOLS.map((entry) => (
              <button
                key={entry.tool}
                type="button"
                aria-pressed={tool === entry.tool}
                title={`${entry.label} (${entry.key.toUpperCase()})`}
                onClick={() => setTool(entry.tool)}
                style={{ ...ui.secondaryButton, ...pressedStyle(tool === entry.tool) }}
              >
                {entry.label}{' '}
                <span style={{ color: 'var(--faint)' }}>{entry.key.toUpperCase()}</span>
              </button>
            ))}
          </nav>
        )}

        {editable && session && selectedObjects.length > 0 && (
          <PropertiesPanel
            selected={selectedObjects}
            objects={objects}
            onVariant={(id, variant) => {
              const parsed = variantSchema.safeParse(variant);
              if (parsed.success) updateFields(session.doc, id, { variant: parsed.data });
            }}
            onArrange={arrange}
            onParents={(changes) => step(() => setParents(session.doc, changes))}
            onDelete={deleteSelection}
          />
        )}
      </div>
    </div>
  );
}

function PenBar({ pen, onChange }: { pen: Pen; onChange: (pen: Pen) => void }) {
  return (
    <div aria-label="Pen options" role="group" style={penBarStyle}>
      {PEN_COLORS.map((color) => (
        <button
          key={color.value}
          type="button"
          aria-label={color.name}
          title={color.name}
          aria-pressed={pen.color === color.value}
          onClick={() => onChange({ ...pen, color: color.value })}
          style={{
            width: 24,
            height: 24,
            padding: 0,
            borderRadius: '50%',
            cursor: 'pointer',
            // As the canvas draws it: black follows the theme's ink.
            background: color.value === DEFAULT_PEN_COLOR ? 'var(--ink)' : color.value,
            border: '2px solid var(--surface)',
            boxShadow:
              pen.color === color.value ? '0 0 0 2px var(--accent)' : '0 0 0 1px var(--border)',
          }}
        />
      ))}
      {PEN_SIZES.map((size) => (
        <button
          key={size.variant}
          type="button"
          aria-pressed={pen.variant === size.variant}
          onClick={() => onChange({ ...pen, variant: size.variant })}
          style={{ ...ui.secondaryButton, ...pressedStyle(pen.variant === size.variant) }}
        >
          {size.label}
        </button>
      ))}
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
            color: 'var(--on-color)',
            fontSize: 12,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            border: peer.isSelf ? '2px solid var(--text)' : '2px solid var(--surface)',
          }}
        >
          {peer.name.slice(0, 1).toUpperCase()}
        </span>
      ))}
      {others.length === 0 && <span style={{ color: 'var(--muted)', fontSize: 13 }}>Only you</span>}
    </div>
  );
}

function StatusBanner({ status }: { status: ConnectionStatus }) {
  if (status === 'online' || status === 'connecting') return null;
  if (status === 'denied') {
    return (
      <div
        role="alert"
        style={{ ...bannerStyle, background: 'var(--alert-bg)', color: 'var(--alert-text)' }}
      >
        You no longer have access to this board.
      </div>
    );
  }
  return (
    <div
      role="status"
      style={{ ...bannerStyle, background: 'var(--warning-bg)', color: 'var(--warning-text)' }}
    >
      Offline — changes saved locally and will sync when you reconnect.
    </div>
  );
}

function PropertiesPanel({
  selected,
  objects,
  onVariant,
  onArrange,
  onParents,
  onDelete,
}: {
  selected: BoardObject[];
  objects: BoardObject[];
  onVariant: (id: string, variant: string) => void;
  onArrange: (direction: ReorderDirection) => void;
  onParents: (changes: { id: string; parentId: string | null }[]) => void;
  onDelete: () => void;
}) {
  const single = selected.length === 1 ? selected[0] : undefined;
  const variants: readonly string[] = single ? OBJECT_VARIANTS[single.type as ObjectType] : [];

  const frames = selected.filter((object) => object.type === 'frame');
  const items = selected.filter((object) => object.type !== 'frame' && object.type !== 'connector');
  // With one frame selected, everything else goes into it; with none, each into the one below.
  const sticking = items.flatMap((item) => {
    const frame =
      frames.length === 1
        ? frames[0]
        : frames.length === 0
          ? frameAt(objects, centreOf(item))
          : undefined;
    return frame && item.parentId !== frame.id ? [{ id: item.id, parentId: frame.id }] : [];
  });
  const stuck = selected.filter((object) => object.parentId);

  const onlyFrame = single?.type === 'frame' ? single : undefined;
  const loose = onlyFrame ? looseInside(objects, onlyFrame) : [];
  const stuckCount = onlyFrame ? objects.filter((o) => o.parentId === onlyFrame.id).length : 0;
  const parent = single?.parentId ? objects.find((o) => o.id === single.parentId) : undefined;

  return (
    <aside aria-label="Properties" style={panelStyle}>
      <strong style={{ textTransform: 'capitalize' }}>
        {single ? single.type : `${selected.length} items`}
      </strong>
      {single && variants.length > 1 && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          Style
          <select
            value={single.variant}
            onChange={(event) => onVariant(single.id, event.target.value)}
            className="input"
          >
            {variants.map((variant) => (
              <option key={variant} value={variant}>
                {variant}
              </option>
            ))}
          </select>
        </label>
      )}
      <div role="group" aria-label="Arrange" style={groupStyle}>
        <span style={{ fontSize: 13 }}>Arrange</span>
        {ARRANGE.map((entry) => (
          <button
            key={entry.direction}
            type="button"
            title={`${entry.label} (${entry.key})`}
            style={ui.secondaryButton}
            onClick={() => onArrange(entry.direction)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {sticking.length > 0 && (
        <button type="button" style={ui.secondaryButton} onClick={() => onParents(sticking)}>
          Stick to frame
        </button>
      )}
      {onlyFrame && (
        <>
          <span style={ui.muted}>
            {stuckCount} {stuckCount === 1 ? 'item' : 'items'} stuck
          </span>
          {loose.length > 0 && (
            <button
              type="button"
              style={ui.secondaryButton}
              onClick={() => onParents(loose.map(({ id }) => ({ id, parentId: onlyFrame.id })))}
            >
              Stick items inside
            </button>
          )}
        </>
      )}
      {single?.parentId && <span style={ui.muted}>In frame: {parent?.text || 'Untitled'}</span>}
      {stuck.length > 0 && (
        <button
          type="button"
          style={ui.secondaryButton}
          onClick={() => onParents(stuck.map(({ id }) => ({ id, parentId: null })))}
        >
          Unstick from frame
        </button>
      )}
      {single && single.type !== 'draw' && (
        <span style={ui.muted}>Double-click or press Enter to edit text</span>
      )}
      <button
        type="button"
        style={{ ...ui.secondaryButton, color: 'var(--danger)' }}
        onClick={onDelete}
      >
        Delete
      </button>
    </aside>
  );
}

const pressedStyle = (pressed: boolean): CSSProperties => ({
  background: pressed ? 'var(--pressed-bg)' : 'var(--surface)',
  borderColor: pressed ? 'var(--accent)' : 'var(--border)',
  color: pressed ? 'var(--pressed-text)' : 'var(--text-soft)',
});

const groupStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 };

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 16,
  padding: '8px 14px',
  background: 'var(--surface)',
  borderBottom: '1px solid var(--border-soft)',
};

const chipStyle: CSSProperties = {
  fontSize: 12,
  padding: '3px 8px',
  borderRadius: 999,
  background: 'var(--chip-bg)',
  color: 'var(--text-soft)',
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
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};

const penBarStyle: CSSProperties = {
  position: 'absolute',
  left: '50%',
  bottom: 76,
  transform: 'translateX(-50%)',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: 8,
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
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
  maxHeight: 'calc(100% - 32px)',
  boxSizing: 'border-box',
  overflowY: 'auto',
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};
