// The board screen: loads the board, opens its session, and holds the toolbar, the properties
// panel and the keyboard shortcuts. The canvas itself is in Canvas.tsx.
import {
  OBJECT_VARIANTS,
  canComment,
  canEdit,
  canManage,
  listObjects,
  variantSchema,
  type Board,
  type BoardObject,
  type ObjectType,
  type ReorderDirection,
  type User,
} from '@mirro/shared';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

import { api, ApiError } from '../api';
import { NotificationBell } from '../NotificationBell';
import { navigate, Redirect } from '../router';
import { getSession } from '../session';
import { ThemeToggle } from '../ThemeToggle';
import { ui } from '../ui';
import { AiNotices } from './AiNotices';
import { AiPanel } from './AiPanel';
import { Canvas, type CanvasHandle, type Pen, type Pending, type Tool } from './Canvas';
import { CommentsPanel } from './CommentsPanel';
import { ExportMenu, ExportNotice, useBoardExport } from './ExportMenu';
import { centreOf } from './geometry';
import { HistoryPanel, PreviewBanner, RestoreNotice } from './HistoryPanel';
import {
  addTemplate,
  arrangeObjects,
  duplicateObjects,
  frameAt,
  looseInside,
  moveObjects,
  movingSet,
  removeObjects,
  setFill,
  setParents,
  undoAi,
  updateFields,
  type ShapeChoice,
} from './ops';
import { DEFAULT_PEN_COLOR, PEN_COLORS, SHAPE_FILLS } from './palette';
import { pinsOf, type Pin } from './pins';
import { usePeers, type Peer } from './presence';
import { ShareDialog } from './ShareDialog';
import { TemplateCard, TemplateMenu } from './TemplateMenu';
import type { Template } from './templates';
import { useAiEdits, type AiEditEntry } from './useAiEdits';
import { useAiJobs } from './useAiJobs';
import { useBoardSession, type ConnectionStatus } from './useBoardSession';
import { useCommentLink, useComments, type CommentDraft } from './useComments';
import { useVersionHistory } from './useVersionHistory';

const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: 'select', label: 'Select', key: 'v' },
  { tool: 'sticky', label: 'Sticky', key: 's' },
  { tool: 'rect', label: 'Shape', key: 'r' },
  { tool: 'ellipse', label: 'Ellipse', key: 'o' },
  { tool: 'text', label: 'Text', key: 't' },
  { tool: 'frame', label: 'Frame', key: 'f' },
  { tool: 'connector', label: 'Connect', key: 'c' },
  { tool: 'draw', label: 'Pen', key: 'p' },
  { tool: 'comment', label: 'Comment', key: 'm' },
];

/** What someone who may comment but not edit gets. */
const COMMENTER_TOOLS = TOOLS.filter(({ tool }) => tool === 'select' || tool === 'comment');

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

const PEN_SIZES: { variant: Pen['variant']; label: string }[] = [
  { variant: 'thin', label: 'Thin' },
  { variant: 'default', label: 'Medium' },
  { variant: 'thick', label: 'Thick' },
  { variant: 'marker', label: 'Marker' },
];

/** The choices for each shape tool, with an outline of each on a 24 by 24 grid. */
const SHAPE_OPTIONS: {
  [Tool in keyof ShapeChoice]: { variant: ShapeChoice[Tool]; label: string; path: string }[];
} = {
  rect: [
    { variant: 'default', label: 'Rectangle', path: 'M3 6h18v12H3z' },
    {
      variant: 'rounded',
      label: 'Rounded rectangle',
      path: 'M8 6h8a5 5 0 0 1 5 5v2a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5v-2a5 5 0 0 1 5-5z',
    },
    { variant: 'diamond', label: 'Diamond', path: 'M12 3l9 9-9 9-9-9z' },
    {
      variant: 'cylinder',
      label: 'Cylinder',
      path: 'M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6',
    },
    {
      variant: 'cloud',
      label: 'Cloud',
      path: 'M7 18a4 4 0 0 1-.5-8A5.5 5.5 0 0 1 17 9a4.5 4.5 0 0 1 0 9z',
    },
    { variant: 'parallelogram', label: 'Parallelogram', path: 'M7 6h15l-5 12H2z' },
    { variant: 'server', label: 'Server', path: 'M5 3h14v18H5zM5 9h14M5 15h14' },
  ],
  ellipse: [
    { variant: 'default', label: 'Ellipse', path: 'M2 12a10 7 0 1 0 20 0a10 7 0 1 0-20 0' },
    { variant: 'circle', label: 'Circle', path: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0' },
    {
      variant: 'actor',
      label: 'Person',
      path: 'M9 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M12 8v8M6 11h12M12 16l-5 6M12 16l5 6',
    },
  ],
};

// Constants, because Canvas republishes the selection whenever the array changes.
const NO_PEERS: Peer[] = [];
const NO_SELECTION: string[] = [];
const NO_PINS: Pin[] = [];
const ignore = () => {};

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
        <NoAccess message={loadError} />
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

/** Why the board cannot be shown, and the way back. */
function NoAccess({ message }: { message: string }) {
  return (
    <div style={ui.card}>
      <p role="alert" style={ui.error}>
        {message}
      </p>
      <a
        href="/"
        onClick={(e) => (e.preventDefault(), navigate('/'))}
        style={{ color: 'var(--accent)' }}
      >
        Back to boards
      </a>
    </div>
  );
}

function BoardView({ board, user, token }: { board: Board; user: User; token: string }) {
  const { session, objects, status, role, loaded } = useBoardSession(
    board.id,
    token,
    user,
    board.role,
  );
  // Removed from the board, or it is gone: nothing of it is shown or can be done.
  const denied = status === 'denied';
  const editable = canEdit(role);
  const commentable = canComment(role);
  const manageable = canManage(role);
  const [sharing, setSharing] = useState(false);
  // A demoted owner's dialog closes, and must not reopen if they are promoted again.
  if (sharing && (!manageable || denied)) setSharing(false);
  const peers = usePeers(session?.awareness ?? null);

  const [tool, setToolState] = useState<Tool>('select');
  const [pending, setPending] = useState<Pending | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pen, setPen] = useState<Pen>({ color: PEN_COLORS[0]!.value, variant: 'default' });
  const [shapes, setShapes] = useState<ShapeChoice>({ rect: 'default', ellipse: 'default' });
  const clipboard = useRef<BoardObject[]>([]);
  // What is docked beside the canvas.
  const [panel, setPanel] = useState<'history' | 'comments' | 'ai' | null>(null);
  if ((panel === 'history' || panel === 'ai') && !editable) setPanel(null);
  const ai = useAiJobs(board.id, editable && !denied, status, user.id);
  const aiEdits = useAiEdits(session?.doc ?? null);
  const canvasRef = useRef<CanvasHandle>(null);
  const [focus, setFocus] = useState<{ ids: string[]; key: number } | null>(null);
  const comments = useComments(board.id, status);
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null);
  // Placing a draft opens the panel to write it in; leaving the panel drops it.
  if (commentDraft && !commentable) setCommentDraft(null);
  else if (commentDraft && panel !== 'comments') setPanel('comments');
  if (denied && (panel || commentDraft)) {
    setPanel(null);
    setCommentDraft(null);
  }
  const showPanel = (next: typeof panel) => {
    setPanel(next);
    if (next !== 'comments') setCommentDraft(null);
  };
  // Bumped by a link, so that a thread already selected is brought into view again.
  const [revealKey, setRevealKey] = useState(0);
  useCommentLink((id) => {
    showPanel('comments');
    setThreadId(id);
    setRevealKey((value) => value + 1);
    // It may be newer than the list in hand.
    void comments.retry();
  });
  const history = useVersionHistory({
    boardId: board.id,
    open: panel === 'history',
    session,
    role,
    status,
  });
  const { preview } = history;
  const exporter = useBoardExport(board.title);
  // A preview starts with nothing selected, being typed or half-made.
  if (preview && (selection.length > 0 || editingId || pending || tool !== 'select')) {
    setSelection([]);
    setEditingId(null);
    setPending(null);
    setToolState('select');
  }

  // A tool the role no longer allows is put down.
  if (tool !== 'select' && !editable && !(tool === 'comment' && commentable)) {
    setToolState('select');
  }
  const pins = useMemo(
    () => pinsOf(comments.threads, threadId, commentDraft),
    [comments.threads, threadId, commentDraft],
  );

  // Changing tool also cancels a half-made connector. The pen and the comment tool start with
  // nothing selected.
  const setTool = (next: Tool) => {
    setToolState(next);
    setPending(null);
    if (next === 'draw' || next === 'comment') setSelection([]);
  };

  // The selection can only name objects that still exist (remote deletes, undo).
  const liveSelection = useMemo(() => {
    const ids = new Set(objects.map((object) => object.id));
    return selection.filter((id) => ids.has(id));
  }, [objects, selection]);
  const selectedObjects = useMemo(() => {
    const wanted = new Set(liveSelection);
    return objects.filter((object) => wanted.has(object.id));
  }, [objects, liveSelection]);
  /** Runs one edit as its own undo step. */
  const step = (edit: () => void) => {
    session?.undoManager.stopCapturing();
    edit();
    session?.undoManager.stopCapturing();
  };

  // A preview is left first, so that the change to the live board is seen.
  const undoAiChange = (jobId: string) => {
    if (!session) return;
    history.back();
    step(() => undoAi(session.doc, jobId));
  };

  const showAiChange = (edit: AiEditEntry) => {
    const made = new Set(edit.created.map(({ id }) => id));
    const created = objects.filter((object) => made.has(object.id));
    const frames = created.filter((object) => object.type === 'frame');
    const ids = (frames.length > 0 ? frames : created).map((object) => object.id);
    history.back();
    // Nothing is selected: the properties panel would cover what is being shown.
    setSelection([]);
    setFocus((last) => ({ ids, key: (last?.key ?? 0) + 1 }));
  };

  const pickTemplate = (template: Template) => {
    if (!session) return;
    setTool('select');
    setSelection([]);
    setEditingId(null);
    const centre = canvasRef.current?.viewCentre() ?? { x: 0, y: 0 };
    let ids: string[] = [];
    step(() => (ids = addTemplate(session.doc, template, centre, user.id)));
    setFocus((last) => ({ ids, key: (last?.key ?? 0) + 1 }));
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
    if (!session || denied) return;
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
      // A preview is read-only, and the live board behind it must not change unseen.
      if (preview) {
        if (event.key === 'Escape') history.back();
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod) {
        if (key === 'z' && !event.shiftKey) {
          event.preventDefault();
          session.aiUndo.undo();
        } else if ((key === 'z' && event.shiftKey) || key === 'y') {
          event.preventDefault();
          session.aiUndo.redo();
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
      if (!editable) {
        // A commenter has the two tools and nothing else.
        const picked = COMMENTER_TOOLS.find((entry) => entry.key === key);
        if (commentable && picked && !event.altKey) setTool(picked.tool);
        return;
      }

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
        {!editable && !denied && (
          <span style={chipStyle}>{canComment(role) ? 'Can comment' : 'View only'}</span>
        )}
        {!denied && <Presence peers={peers} />}
        <ThemeToggle />
        {editable && !denied && (
          <button
            type="button"
            aria-pressed={panel === 'history'}
            style={{ ...ui.secondaryButton, ...pressedStyle(panel === 'history') }}
            onClick={() => showPanel(panel === 'history' ? null : 'history')}
          >
            History
          </button>
        )}
        {editable && !denied && (
          <button
            type="button"
            aria-pressed={panel === 'ai'}
            style={{ ...ui.secondaryButton, ...pressedStyle(panel === 'ai') }}
            onClick={() => showPanel(panel === 'ai' ? null : 'ai')}
          >
            AI
          </button>
        )}
        {editable && !denied && !preview && session && <TemplateMenu onPick={pickTemplate} />}
        {!denied && (
          <button
            type="button"
            aria-pressed={panel === 'comments'}
            style={{ ...ui.secondaryButton, ...pressedStyle(panel === 'comments') }}
            onClick={() => showPanel(panel === 'comments' ? null : 'comments')}
          >
            Comments{comments.openCount > 0 && ` (${comments.openCount})`}
          </button>
        )}
        {!denied && session && (
          <ExportMenu
            exporting={exporter.exporting}
            // What is on screen: an old version while it is being looked at.
            onExport={(format) => void exporter.start(preview ? preview.objects : objects, format)}
          />
        )}
        <NotificationBell />
        {manageable && !denied && (
          <button type="button" style={shareButtonStyle} onClick={() => setSharing(true)}>
            Share
          </button>
        )}
      </header>

      {sharing && manageable && !denied && (
        <ShareDialog
          scope={{ kind: 'board', id: board.id }}
          userId={user.id}
          onClose={() => setSharing(false)}
        />
      )}

      <StatusBanner status={status} />

      {denied ? (
        <main style={{ ...ui.page, flex: 1, minHeight: 0 }}>
          <NoAccess message="This board was deleted, or you no longer have access to it." />
        </main>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            {preview && (
              <PreviewBanner
                version={preview.version}
                canRestore={status === 'online' && !history.restoring && !history.loadingId}
                restoring={history.restoring}
                onRestore={history.restore}
                onBack={history.back}
              />
            )}
            <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
              {session ? (
                <Canvas
                  session={session}
                  objects={preview ? preview.objects : objects}
                  peers={preview ? NO_PEERS : peers}
                  editable={editable && !preview}
                  tool={preview ? 'select' : tool}
                  pen={pen}
                  shapes={shapes}
                  onToolDone={() => setTool('select')}
                  pending={pending}
                  onPendingChange={setPending}
                  selection={preview ? NO_SELECTION : liveSelection}
                  onSelectionChange={preview ? ignore : setSelection}
                  editingId={preview ? null : editingId}
                  onEditingChange={preview ? ignore : setEditingId}
                  commentable={commentable && !preview}
                  pins={preview ? NO_PINS : pins}
                  selectedThreadId={threadId}
                  revealKey={revealKey}
                  focus={focus}
                  handleRef={canvasRef}
                  onDraft={setCommentDraft}
                  onPinClick={(id) => {
                    showPanel('comments');
                    setThreadId(id);
                  }}
                />
              ) : (
                <p style={{ ...ui.muted, padding: 16 }}>Connecting to the board…</p>
              )}

              {/* Laid over the canvas. The properties panel gets what the bars leave, however many
                rows they wrap to. */}
              <div style={overlayStyle}>
                <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
                  {editable && !preview && session && selectedObjects.length > 0 && (
                    <PropertiesPanel
                      selected={selectedObjects}
                      objects={objects}
                      onVariant={(id, variant) => {
                        const parsed = variantSchema.safeParse(variant);
                        if (parsed.success) updateFields(session.doc, id, { variant: parsed.data });
                      }}
                      onFill={(ids, fill) => step(() => setFill(session.doc, ids, fill))}
                      onArrange={arrange}
                      onParents={(changes) => step(() => setParents(session.doc, changes))}
                      onDelete={deleteSelection}
                    />
                  )}
                  {editable &&
                    !preview &&
                    session &&
                    loaded &&
                    objects.length === 0 &&
                    tool === 'select' && (
                      <div style={emptyStyle}>
                        <TemplateCard onPick={pickTemplate} />
                      </div>
                    )}
                </div>
                <div style={barsStyle}>
                  {editable && !preview && tool === 'draw' && (
                    <PenBar pen={pen} onChange={setPen} />
                  )}
                  {editable && !preview && (tool === 'rect' || tool === 'ellipse') && (
                    <ShapeBar tool={tool} shapes={shapes} onChange={setShapes} />
                  )}

                  {commentable && !preview && (
                    <nav aria-label="Tools" style={toolbarStyle}>
                      {(editable ? TOOLS : COMMENTER_TOOLS).map((entry) => (
                        <button
                          key={entry.tool}
                          type="button"
                          aria-pressed={tool === entry.tool}
                          title={`${entry.label} (${entry.key.toUpperCase()})`}
                          onClick={() => setTool(entry.tool)}
                          style={{ ...ui.secondaryButton, ...pressedStyle(tool === entry.tool) }}
                        >
                          {entry.label}{' '}
                          <span
                            style={{
                              color: tool === entry.tool ? 'inherit' : 'var(--faint)',
                            }}
                          >
                            {entry.key.toUpperCase()}
                          </span>
                        </button>
                      ))}
                    </nav>
                  )}
                </div>
              </div>
              <div style={noticesStyle}>
                {exporter.message && (
                  <ExportNotice message={exporter.message} onDismiss={exporter.dismiss} />
                )}
                {history.notice && history.notice.session === session && editable && (
                  <RestoreNotice
                    key={history.notice.id}
                    notice={history.notice}
                    onDismiss={history.dismissNotice}
                  />
                )}
                {editable && session && (
                  <AiNotices
                    session={session}
                    ai={ai}
                    edits={aiEdits}
                    onShow={showAiChange}
                    onUndo={undoAiChange}
                    onShowComments={() => showPanel('comments')}
                  />
                )}
              </div>
            </div>
          </div>
          {panel === 'history' && <HistoryPanel boardId={board.id} history={history} />}
          {panel === 'ai' && (
            <AiPanel
              objects={objects}
              selection={liveSelection}
              online={status === 'online'}
              ai={ai}
              edits={aiEdits}
              onUndo={undoAiChange}
              onMakeDiagram={() => {
                const at = canvasRef.current?.viewCentre();
                if (at) void ai.makeDiagram(at);
              }}
              onMakeNotes={() => {
                const at = canvasRef.current?.viewCentre();
                if (at) void ai.makeNotes(at);
              }}
            />
          )}
          {panel === 'comments' && (
            <CommentsPanel
              boardId={board.id}
              userId={user.id}
              role={role}
              comments={comments}
              selectedThreadId={threadId}
              onSelectThread={setThreadId}
              draft={commentDraft}
              onDraftChange={setCommentDraft}
            />
          )}
        </div>
      )}
    </div>
  );
}

function PenBar({ pen, onChange }: { pen: Pen; onChange: (pen: Pen) => void }) {
  return (
    <div aria-label="Pen options" role="group" style={penBarStyle}>
      {PEN_COLORS.map((color) => (
        <Swatch
          key={color.value}
          label={color.name}
          // As the canvas draws it: black follows the theme's ink.
          background={color.value === DEFAULT_PEN_COLOR ? 'var(--ink)' : color.value}
          pressed={pen.color === color.value}
          onClick={() => onChange({ ...pen, color: color.value })}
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

function ShapeBar({
  tool,
  shapes,
  onChange,
}: {
  tool: keyof ShapeChoice;
  shapes: ShapeChoice;
  onChange: (shapes: ShapeChoice) => void;
}) {
  return (
    <div aria-label="Shapes" role="group" style={penBarStyle}>
      {SHAPE_OPTIONS[tool].map((option) => (
        <button
          key={option.variant}
          type="button"
          aria-label={option.label}
          title={option.label}
          aria-pressed={shapes[tool] === option.variant}
          onClick={() => onChange({ ...shapes, [tool]: option.variant })}
          style={{
            ...ui.secondaryButton,
            ...pressedStyle(shapes[tool] === option.variant),
            display: 'flex',
            padding: 6,
          }}
        >
          <svg
            aria-hidden
            width={22}
            height={22}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path d={option.path} />
          </svg>
        </button>
      ))}
    </div>
  );
}

/** A round colour button, for the pen's colours and the shape fills. */
function Swatch({
  label,
  background,
  pressed,
  onClick,
}: {
  label: string;
  background: string;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      style={{
        width: 24,
        height: 24,
        padding: 0,
        borderRadius: '50%',
        cursor: 'pointer',
        background,
        border: '2px solid var(--surface)',
        boxShadow: pressed ? '0 0 0 2px var(--accent)' : '0 0 0 1px var(--border)',
      }}
    />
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
            color: 'var(--on-peer)',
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
  // A denied board says so in place of the canvas.
  if (status !== 'offline') return null;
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
  onFill,
  onArrange,
  onParents,
  onDelete,
}: {
  selected: BoardObject[];
  objects: BoardObject[];
  onVariant: (id: string, variant: string) => void;
  onFill: (ids: string[], fill: string | null) => void;
  onArrange: (direction: ReorderDirection) => void;
  onParents: (changes: { id: string; parentId: string | null }[]) => void;
  onDelete: () => void;
}) {
  const single = selected.length === 1 ? selected[0] : undefined;
  const variants: readonly string[] = single ? OBJECT_VARIANTS[single.type as ObjectType] : [];
  // For notes, lime comes first as it is what new ones get, and 'default' is called by its colour.
  const sticky = single?.type === 'sticky';
  const styles = sticky ? ['lime', ...variants.filter((variant) => variant !== 'lime')] : variants;

  const shapes = selected.filter((object) => object.type === 'rect' || object.type === 'ellipse');
  const fillShapes = (fill: string | null) =>
    onFill(
      shapes.map((object) => object.id),
      fill,
    );
  const filledWith = (fill: string | null) => shapes.every((object) => object.fill === fill);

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
      {/* A shape is chosen before it is placed, from the bar. */}
      {single && single.type !== 'rect' && single.type !== 'ellipse' && variants.length > 1 && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
          Style
          <select
            value={single.variant}
            onChange={(event) => onVariant(single.id, event.target.value)}
            className="input"
          >
            {styles.map((variant) => (
              <option key={variant} value={variant}>
                {sticky && variant === 'default' ? 'yellow' : variant}
              </option>
            ))}
          </select>
        </label>
      )}
      {shapes.length > 0 && (
        <div role="group" aria-label="Fill" style={groupStyle}>
          <span style={{ fontSize: 13 }}>Fill</span>
          <div style={swatchesStyle}>
            <Swatch
              label="No fill colour"
              // A diagonal line across an empty circle.
              background="linear-gradient(to top right, transparent 45%, var(--muted) 45% 55%, transparent 55%)"
              pressed={filledWith(null)}
              onClick={() => fillShapes(null)}
            />
            {SHAPE_FILLS.map((fill) => (
              <Swatch
                key={fill.value}
                label={fill.name}
                background={fill.value}
                pressed={filledWith(fill.value)}
                onClick={() => fillShapes(fill.value)}
              />
            ))}
          </div>
        </div>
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
  background: pressed ? 'var(--tool-on-bg)' : 'var(--surface)',
  borderColor: pressed ? 'var(--accent)' : 'var(--border)',
  color: pressed ? 'var(--tool-on-text)' : 'var(--text-soft)',
});

const groupStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 };

const swatchesStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 10 };

const headerStyle: CSSProperties = {
  display: 'flex',
  // On a phone the buttons take a second row instead of running off the screen.
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 16,
  padding: '8px 14px',
  background: 'var(--surface)',
  borderBottom: '1px solid var(--border-soft)',
};

const shareButtonStyle: CSSProperties = {
  ...ui.primaryButton,
  fontSize: 14,
  padding: '6px 14px',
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

// Lets clicks through to the canvas everywhere but on what is in it.
const overlayStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  pointerEvents: 'none',
};

// Where an empty board offers templates: clear of the zoom buttons at the top of a narrow screen.
const emptyStyle: CSSProperties = {
  position: 'absolute',
  inset: '60px 12px 0',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
};

// Over the top of the canvas, below the zoom buttons, which a wide message would cover. Lets clicks
// through everywhere but on a message.
const noticesStyle: CSSProperties = {
  position: 'absolute',
  left: 16,
  right: 16,
  top: 68,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
  pointerEvents: 'none',
};

const barsStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
  padding: '8px 12px 16px',
};

/** What the toolbar and the option bars share: no wider than the canvas, wrapping when they must. */
const barStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'center',
  maxWidth: '100%',
  boxSizing: 'border-box',
  pointerEvents: 'auto',
};

const toolbarStyle: CSSProperties = {
  ...barStyle,
  gap: 6,
  padding: 6,
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};

const penBarStyle: CSSProperties = {
  ...barStyle,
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
  pointerEvents: 'auto',
  width: 180,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 12,
  maxHeight: 'calc(100% - 16px)',
  boxSizing: 'border-box',
  overflowY: 'auto',
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};
