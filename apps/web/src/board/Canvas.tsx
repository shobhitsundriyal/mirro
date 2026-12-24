// The board canvas: a Konva stage with three layers (objects, tools, presence). Pan and zoom
// are applied to the stage directly, not through React state, so a pan does not re-render shapes.
// Only objects near the screen are mounted (see viewport.ts).
import { getObjectsMap, type BoardObject, type Variant } from '@mirro/shared';
import Konva from 'konva';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type Ref,
  type SetStateAction,
} from 'react';
import {
  Arrow,
  Ellipse,
  Group,
  Layer,
  Line,
  Rect,
  Shape,
  Stage,
  Text,
  Transformer,
} from 'react-konva';
import type { Anchor } from '@mirro/shared';

import {
  anchorPoint,
  boxOf,
  centreOf,
  connectorPoints,
  containsPoint,
  dragBox,
  intersects,
  nearestAnchor,
  normalizeRect,
  normalizeStroke,
  pointsBox,
  simplifyStroke,
  type Box,
  type Point,
} from './geometry';
import { CommentPins } from './CommentPins';
import { cornerOf, layoutPins, middleOf, PIN_SIZE, type Pin } from './pins';
import type { CommentDraft } from './useComments';
import { useTheme } from '../theme';
import { PALETTES, penColor } from './palette';
import { applyDetailWithin, LOW_DETAIL_ZOOM } from './lod';
import { ObjectsLayer } from './ObjectsLayer';
import { asLine, penStyle } from './shape-paths';
import { OutlineRect, scaleHandle, type PointerHandlers } from './shapes';
import type { Peer } from './presence';
import {
  createConnector,
  createShape,
  createStroke,
  frameAt,
  movingSet,
  moveObjects,
  resizeObjects,
  type Move,
  type ShapeChoice,
} from './ops';
import { textLayout } from './text-layout';
import {
  contentBounds,
  createListCache,
  createPathCache,
  cullArea,
  dotGrid,
  fitView,
  paintedContentBounds,
  viewCentre,
  visibleObjects,
  zoomAbout,
  type View,
} from './viewport';
import { ZoomControls } from './ZoomControls';
import { TextEditor } from './TextEditor';
import type { BoardSession } from './useBoardSession';

export type Tool =
  'select' | 'sticky' | 'rect' | 'ellipse' | 'text' | 'frame' | 'connector' | 'draw' | 'comment';
type ShapeTool = 'sticky' | 'rect' | 'ellipse' | 'text' | 'frame';
/** The shapes that are sized by dragging them out. */
type DragTool = 'rect' | 'ellipse' | 'frame';

export interface Pen {
  color: string;
  variant: 'default' | 'thin' | 'thick' | 'marker';
}

/** The pen stroke being drawn. It lives outside React state, to keep pointer moves cheap. */
interface Stroke {
  pointerId: number;
  /** Flat x,y pairs in board coordinates. */
  points: number[];
  pen: Pen;
  listeners: AbortController;
}

/** A shape being dragged out, which is written to the doc only on release. */
interface Placement {
  pointerId: number;
  kind: DragTool;
  /** As chosen at the press. */
  variant: Variant;
  /** The press, on the board and on screen. */
  from: Point;
  clientX: number;
  clientY: number;
  /** Set once it has moved far enough not to be a click, and stays set. */
  dragged: boolean;
  listeners: AbortController;
}

const MAX_STROKE_POINTS = 2000;
/** The smallest side a shape can be dragged out or resized to, in board units. */
const MIN_SIDE = 10;

const CREATION_TOOLS = new Set<Tool>(['sticky', 'rect', 'ellipse', 'text', 'frame']);
const isDragTool = (tool: Tool): tool is DragTool =>
  tool === 'rect' || tool === 'ellipse' || tool === 'frame';
/** Low enough for Fit to take in a board some 12,000 units wide. */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;
const CURSOR_INTERVAL_MS = 50; // at most 20 a second
const ZOOM_STEP = 1.25;
const FIT_PADDING = 48;
/** What the notices at the top and the tools at the bottom cover, beyond the padding. */
const COVERED = { top: 120, bottom: 70 };
/** How long after the last pan or wheel step the objects catch the pointer again. */
const GESTURE_END_MS = 150;
/** The canvas width from which the zoom buttons fit beside the toolbar. */
const ZOOM_BESIDE_TOOLBAR = 1060;
const NONE: ReadonlySet<string> = new Set();

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

// Only the left button drags objects; the middle button pans.
Konva.dragButtons = [0];

export interface Pending {
  objectId: string;
  anchor: Anchor;
}

interface DragState {
  leaderId: string;
  /** Objects the user grabbed, as selected. */
  direct: string[];
  /** Everything that moves: the grabbed objects plus the children of any grabbed frame. */
  moving: string[];
  start: Map<string, Point>;
  /** How far it has been dragged, for what has no node to read it from. */
  offset: Point;
}

/** A press with the comment tool, which places a comment if released without dragging. */
interface CommentPress {
  pointerId: number;
  clientX: number;
  clientY: number;
  objectId: string | null;
}

/** A press inside a selected frame, which becomes a drag of it once the pointer moves. */
interface FramePress {
  id: string;
  event: PointerEvent;
}

/** What the page may ask of the canvas, which alone holds the view. */
export interface CanvasHandle {
  /** The board point in the middle of what is on screen. */
  viewCentre: () => Point | null;
}

export interface CanvasProps {
  handleRef: Ref<CanvasHandle>;
  session: BoardSession;
  objects: BoardObject[];
  peers: Peer[];
  editable: boolean;
  tool: Tool;
  pen: Pen;
  shapes: ShapeChoice;
  onToolDone: () => void;
  selection: string[];
  onSelectionChange: (ids: string[]) => void;
  editingId: string | null;
  onEditingChange: Dispatch<SetStateAction<string | null>>;
  pending: Pending | null;
  onPendingChange: (pending: Pending | null) => void;
  /** May place comments, which needs less than editing. */
  commentable: boolean;
  pins: Pin[];
  selectedThreadId: string | null;
  /** Changes when the selected thread is asked for again, to bring it into view once more. */
  revealKey: number;
  /** Objects to bring into view, once for each new key. */
  focus: { ids: string[]; key: number } | null;
  onDraft: (draft: CommentDraft) => void;
  onPinClick: (id: string) => void;
}

export function Canvas(props: CanvasProps) {
  const {
    session,
    objects,
    peers,
    editable,
    tool,
    pen,
    shapes,
    onToolDone,
    selection,
    onSelectionChange,
    editingId,
    onEditingChange,
    pending,
    onPendingChange: setPending,
    commentable,
    pins,
    selectedThreadId,
    revealKey,
    focus,
    handleRef,
    onDraft,
    onPinClick,
  } = props;
  const { doc, awareness, undoManager } = session;
  const userId = session.user.id;
  const palette = PALETTES[useTheme()];

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const previewRef = useRef<Konva.Line>(null);
  const strokeRef = useRef<Stroke | null>(null);
  const rectPreviewRef = useRef<Konva.Rect>(null);
  const ellipsePreviewRef = useRef<Konva.Ellipse>(null);
  const placementRef = useRef<Placement | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const seenEditing = useRef<string | null>(null);
  const nodes = useRef(new Map<string, Konva.Node>());
  const dragRef = useRef<DragState | null>(null);
  const marqueeStart = useRef<Point | null>(null);
  const framePress = useRef<FramePress | null>(null);
  const panRef = useRef<{ active: boolean }>({ active: false });
  const spaceHeld = useRef(false);
  // The same as state, for what has to re-render: dragging, the transformer and the cursor.
  const [spaceDown, setSpaceDown] = useState(false);
  const cursorSentAt = useRef(0);
  const selectionRef = useRef(selection);
  const layerRef = useRef<Konva.Layer>(null);
  const zoomLabelRef = useRef<HTMLButtonElement>(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const areaRef = useRef<Box | null>(null);
  /** The painted bounds of everything on the board. */
  const contentRef = useRef<Box | null>(null);
  const lowDetail = useRef(false);
  const gestureTimer = useRef(0);
  const pinsRef = useRef<HTMLDivElement>(null);
  const commentPress = useRef<CommentPress | null>(null);
  const focused = useRef(0);
  /** The selection already brought into view. */
  const revealed = useRef<string | null>(null);

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [pointer, setPointer] = useState<Point | null>(null);
  /** The part of the board whose objects are mounted. */
  const [area, setArea] = useState<Box | null>(null);
  /** Whether the server's copy has arrived, so that a missing object is really missing. */
  const [synced, setSynced] = useState(false);
  /** What a drag in progress moves, which has to stay mounted. */
  const [dragIds, setDragIds] = useState(NONE);

  // By content: the parent passes a new array on every render, a peer's cursor move included.
  const selectionKey = selection.join('\n');
  const selected = useMemo(
    () => new Set(selectionKey ? selectionKey.split('\n') : []),
    [selectionKey],
  );

  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  const activeTool: Tool = editable || (commentable && tool === 'comment') ? tool : 'select';

  useEffect(() => {
    const { provider } = session;
    const onSynced = () => setSynced(provider.synced);
    provider.on('synced', onSynced);
    onSynced();
    return () => {
      provider.off('synced', onSynced);
    };
  }, [session]);

  // What the pins are placed from, read by callbacks that must keep their identity.
  const pinData = useRef<{
    pins: Pin[];
    byId: ReadonlyMap<string, BoardObject>;
    paths: ReadonlyMap<string, number[]>;
  }>({ pins: [], byId: new Map(), paths: new Map() });

  /** Where the pins are on screen now, a drag or resize in progress included. */
  const pinPositions = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return [];
    const { pins: shown, byId: known, paths } = pinData.current;
    const drag = dragRef.current;
    const shapeNow = (id: string) => {
      const object = known.get(id);
      if (!object || object.type === 'connector') return undefined;
      const node = nodes.current.get(id);
      if (node) {
        return {
          x: node.x(),
          y: node.y(),
          w: object.w * node.scaleX(),
          h: object.h * node.scaleY(),
          rotation: node.rotation(),
        };
      }
      // Dragged while off screen, so only the drag knows where it is.
      const start = drag?.start.get(id);
      return start
        ? { ...object, x: start.x + drag!.offset.x, y: start.y + drag!.offset.y }
        : object;
    };
    const anchorOf = (id: string): Point | null => {
      const object = known.get(id);
      if (object?.type !== 'connector') {
        const shape = shapeNow(id);
        return shape ? cornerOf(shape) : null;
      }
      const path = drag
        ? connectorPoints(object, (end) => {
            const shape = shapeNow(end);
            return shape && boxOf(shape);
          })
        : paths.get(id);
      return path ? middleOf(path) : null;
    };
    const view = { x: stage.x(), y: stage.y(), scale: stage.scaleX() };
    return layoutPins(shown, anchorOf, view);
  }, []);

  const placePins = useCallback(() => {
    const overlay = pinsRef.current;
    if (!overlay) return;
    const positions = pinPositions();
    Array.from(overlay.children as HTMLCollectionOf<HTMLElement>).forEach((element, i) => {
      const at = positions[i];
      element.style.visibility = at ? 'visible' : 'hidden';
      if (at) element.style.transform = `translate(${at.x}px, ${at.y}px)`;
    });
  }, [pinPositions]);

  /** Everything that follows from the stage having moved, zoomed or been resized. */
  const viewChanged = useCallback(() => {
    const stage = stageRef.current;
    const view: View = stage
      ? { x: stage.x(), y: stage.y(), scale: stage.scaleX() }
      : { x: 0, y: 0, scale: 1 };
    // Straight to the element, as the stage moves without a render. The gradient's dot is in the
    // middle of its tile, hence the half gap.
    const container = containerRef.current;
    if (container) {
      const { gap, x, y } = dotGrid(view);
      container.style.backgroundSize = `${gap}px ${gap}px`;
      container.style.backgroundPosition = `${x - gap / 2}px ${y - gap / 2}px`;
    }
    const next = cullArea(areaRef.current, view, sizeRef.current, contentRef.current);
    if (next !== areaRef.current) {
      areaRef.current = next;
      setArea(next);
    }
    const low = view.scale < LOW_DETAIL_ZOOM;
    if (low !== lowDetail.current && layerRef.current) {
      lowDetail.current = low;
      applyDetailWithin(layerRef.current);
    }
    const label = zoomLabelRef.current;
    const percent = `${Math.round(view.scale * 100)}%`;
    if (label && label.textContent !== percent) {
      label.textContent = percent;
      label.setAttribute('aria-label', `Zoom ${percent}, reset to 100%`);
    }
  }, []);

  // Resize with the container.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = { width: entry.contentRect.width, height: entry.contentRect.height };
      sizeRef.current = next;
      setSize(next);
      areaRef.current = null; // a new size starts the culled area afresh
      if (next.width > 0 && next.height > 0) viewChanged();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [viewChanged]);

  // Space held means "pan": the objects stop reacting to the drag.
  useEffect(() => {
    const hold = (held: boolean) => {
      spaceHeld.current = held;
      // No button drags a node meanwhile. Turning `draggable` off would re-render every node.
      Konva.dragButtons = held ? [] : [0];
      setSpaceDown(held);
    };
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !isTyping(event.target)) {
        event.preventDefault();
        hold(true);
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') hold(false);
    };
    // The keyup goes elsewhere if the window loses focus while space is down.
    const release = () => hold(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', release);
      Konva.dragButtons = [0];
    };
  }, []);

  // A grip can vanish from under the pointer, which then never leaves it.
  useEffect(() => {
    const container = stageRef.current?.container();
    if (container) container.style.cursor = '';
  }, [activeTool, spaceDown]);

  // The awareness selection follows the local selection.
  useEffect(() => {
    awareness.setLocalStateField('selection', [...selected]);
  }, [awareness, selected]);

  const byId = useMemo(() => new Map(objects.map((object) => [object.id, object])), [objects]);

  const boxes = useMemo(() => {
    const result = new Map<string, Box>();
    for (const object of objects) {
      if (object.type !== 'connector') result.set(object.id, boxOf(object));
    }
    return result;
  }, [objects]);

  const [connectorPaths] = useState(createPathCache);
  const connectorShapes = useMemo(
    () => connectorPaths(objects, (id) => boxes.get(id)),
    [connectorPaths, objects, boxes],
  );

  // Content that grows outside the culled area may be on screen, if the area was being kept.
  useLayoutEffect(() => {
    contentRef.current = paintedContentBounds(objects, connectorShapes);
    if (sizeRef.current.width > 0 && sizeRef.current.height > 0) viewChanged();
  }, [objects, connectorShapes, viewChanged]);

  const editingKey = editable && editingId && byId.has(editingId) ? editingId : null;
  const editing = editingKey ? byId.get(editingKey) : undefined;
  // A sticky keeps its size, so a selection that holds one cannot be resized either.
  const canResize = !editing && ![...selected].some((id) => byId.get(id)?.type === 'sticky');
  const [sameList] = useState(() => createListCache<BoardObject>());
  const items = useMemo(() => {
    if (!area) return [];
    const keep = new Set([...selected, ...dragIds]);
    if (editingKey) keep.add(editingKey);
    return sameList(visibleObjects(objects, connectorShapes, area, keep));
  }, [sameList, objects, connectorShapes, area, selected, dragIds, editingKey]);

  /** Lays the text editor over its object, following pan, zoom and rotation. */
  const placeEditor = useCallback(() => {
    const element = editorRef.current;
    const node = element && nodes.current.get(element.dataset.objectId ?? '');
    if (!element || !node) return;
    element.style.transform = `matrix(${node.getAbsoluteTransform().getMatrix().join(',')})`;
    element.style.opacity = '1';
  }, []);

  useLayoutEffect(placeEditor);

  useLayoutEffect(() => {
    pinData.current = { pins, byId, paths: connectorShapes };
    placePins();
  });

  const register = useCallback(
    (id: string, node: Konva.Node | null) => {
      if (!node) {
        nodes.current.delete(id);
        return;
      }
      nodes.current.set(id, node);
      // react-konva commits after the DOM does, so a new or moved node is placed from here.
      if (editorRef.current?.dataset.objectId === id) placeEditor();
    },
    [placeEditor],
  );

  // The transformer follows the selection (shapes only; connectors are not resized). Run again
  // when nodes mount, as a newly selected object may not have had one.
  const syncTransformer = useCallback(() => {
    const transformer = transformerRef.current;
    if (!transformer) return;
    const targets = editable
      ? [...selected]
          .filter((id) => byId.get(id) && byId.get(id)?.type !== 'connector')
          .map((id) => nodes.current.get(id))
          .filter((node): node is Konva.Node => Boolean(node))
      : [];
    transformer.nodes(targets);
    transformer.getLayer()?.batchDraw();
  }, [selected, editable, byId]);

  useEffect(syncTransformer, [syncTransformer]);

  // Nodes are committed after React's own effects have run.
  const onNodesCommitted = useCallback(() => {
    syncTransformer();
    placePins();
  }, [syncTransformer, placePins]);

  // A new object reaches `objects` a frame after it is created, so a missing one is only closed
  // once it has been seen: it was deleted, here or by someone else.
  useEffect(() => {
    if (editingId && byId.has(editingId) && editable) seenEditing.current = editingId;
    else if (editingId && (seenEditing.current === editingId || !editable)) onEditingChange(null);
  }, [editingId, byId, editable, onEditingChange]);

  /** Opens the text editor on an object. Enter and double-click both come through here. */
  const openEditor = useCallback(
    (id: string) => {
      if (byId.get(id)?.type !== 'draw') onEditingChange(id);
    },
    [byId, onEditingChange],
  );

  // Enter edits the single selected object, as double-click does.
  useEffect(() => {
    if (!editable) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        event.key !== 'Enter' ||
        editingId ||
        // On a button or a link, Enter presses it.
        (target instanceof HTMLElement &&
          ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(target.tagName))
      ) {
        return;
      }
      const current = selectionRef.current;
      if (current.length !== 1) return;
      // Also keeps this Enter out of the textarea that is about to take focus.
      event.preventDefault();
      openEditor(current[0]!);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editable, editingId, openEditor]);

  // ---- pen --------------------------------------------------------------------------------

  const dropStroke = useCallback(() => {
    strokeRef.current?.listeners.abort();
    strokeRef.current = null;
    previewRef.current?.visible(false);
    previewRef.current?.getLayer()?.batchDraw();
  }, []);

  // A change of tool, losing edit rights included, abandons a stroke in progress.
  useEffect(() => dropStroke, [activeTool, dropStroke]);

  /** Where a pointer event is on the board, also for one outside the canvas. */
  function toBoard(event: PointerEvent): Point | null {
    const stage = stageRef.current;
    if (!stage) return null;
    const bounds = stage.container().getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left - stage.x()) / stage.scaleX(),
      y: (event.clientY - bounds.top - stage.y()) / stage.scaleY(),
    };
  }

  function extendStroke(event: PointerEvent): void {
    const stroke = strokeRef.current;
    const stage = stageRef.current;
    if (!stroke || !stage || event.pointerId !== stroke.pointerId) return;
    const point = toBoard(event);
    if (!point) return;
    const { x, y } = point;
    const [lastX = Infinity, lastY = Infinity] = stroke.points.slice(-2);
    if (Math.hypot(x - lastX, y - lastY) * stage.scaleX() < 0.5) return;
    stroke.points.push(x, y);
    previewRef.current?.points(asLine(stroke.points));
  }

  function finishStroke(): void {
    const stroke = strokeRef.current;
    const stage = stageRef.current;
    if (!stroke || !stage) return;
    dropStroke();
    let epsilon = 0.75 / stage.scaleX();
    let points = simplifyStroke(stroke.points, epsilon);
    while (points.length > MAX_STROKE_POINTS * 2) {
      epsilon *= 1.5;
      points = simplifyStroke(stroke.points, epsilon);
    }
    undoManager.stopCapturing();
    createStroke(doc, normalizeStroke(points), stroke.pen, userId);
    undoManager.stopCapturing();
  }

  function startStroke(event: PointerEvent): void {
    // A second finger or pen is ignored. The same pointer again means its release was missed.
    if (strokeRef.current) {
      if (strokeRef.current.pointerId !== event.pointerId) return;
      finishStroke();
    }
    const listeners = new AbortController();
    const { signal } = listeners;
    strokeRef.current = { pointerId: event.pointerId, points: [], pen, listeners };
    previewRef.current?.setAttrs({
      ...penStyle(pen.variant, penColor(pen.color, palette)),
      points: [],
      visible: true,
    });
    extendStroke(event);
    // On the window, so that leaving the canvas or releasing outside it still counts.
    window.addEventListener('pointermove', extendStroke, { signal });
    const end = (up: PointerEvent) => {
      if (up.pointerId === strokeRef.current?.pointerId) finishStroke();
    };
    window.addEventListener('pointerup', end, { signal });
    window.addEventListener('pointercancel', end, { signal });
    // The release is never reported if the window loses focus first.
    window.addEventListener('blur', finishStroke, { signal });
  }

  // ---- dragging out a shape ---------------------------------------------------------------

  const dropPlacement = useCallback(() => {
    placementRef.current?.listeners.abort();
    placementRef.current = null;
    rectPreviewRef.current?.visible(false);
    ellipsePreviewRef.current?.visible(false);
    rectPreviewRef.current?.getLayer()?.batchDraw();
  }, []);

  // A change of tool, losing edit rights included, abandons it, and so does unmounting.
  useEffect(() => dropPlacement, [activeTool, dropPlacement]);

  /** Follows the pointer with the preview. Returns the box, once the press has become a drag. */
  function extendPlacement(event: PointerEvent): Box | null {
    const placement = placementRef.current;
    const to = toBoard(event);
    if (!placement || !to || event.pointerId !== placement.pointerId) return null;
    placement.dragged ||=
      Math.hypot(event.clientX - placement.clientX, event.clientY - placement.clientY) >=
      Konva.dragDistance;
    if (!placement.dragged) return null;
    const { kind, variant } = placement;
    const square = event.shiftKey || variant === 'circle';
    const box = dragBox(placement.from, to, square, MIN_SIDE);
    // A person is not round, so it gets the plain rectangle.
    if (kind === 'ellipse' && variant !== 'actor') {
      ellipsePreviewRef.current?.setAttrs({
        x: box.x + box.w / 2,
        y: box.y + box.h / 2,
        radiusX: box.w / 2,
        radiusY: box.h / 2,
        visible: true,
      });
    } else {
      rectPreviewRef.current?.setAttrs({
        x: box.x,
        y: box.y,
        width: box.w,
        height: box.h,
        visible: true,
      });
    }
    rectPreviewRef.current?.getLayer()?.batchDraw();
    return box;
  }

  function finishPlacement(event: PointerEvent): void {
    const placement = placementRef.current;
    if (!placement || event.pointerId !== placement.pointerId) return;
    const box = extendPlacement(event);
    dropPlacement();
    // A click gets the default size, centred on the press.
    placeRef.current(placement.kind, box ?? placement.from, placement.variant);
  }

  function startPlacement(event: PointerEvent, from: Point, kind: DragTool): void {
    if (event.button !== 0) return;
    // A second finger or pen is ignored. The same pointer again means its release was missed.
    if (placementRef.current && placementRef.current.pointerId !== event.pointerId) return;
    dropPlacement();
    // No text selection while dragging. That also keeps focus where it was, so it is taken off
    // the text editor or toolbar button by hand.
    event.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onEditingChange(null);
    const listeners = new AbortController();
    const { signal } = listeners;
    const { pointerId, clientX, clientY } = event;
    placementRef.current = {
      pointerId,
      kind,
      variant: kind === 'frame' ? 'default' : shapes[kind],
      from,
      clientX,
      clientY,
      dragged: false,
      listeners,
    };
    // On the window, so that releasing outside the canvas still counts. These outlive renders,
    // so they reach nothing but refs.
    window.addEventListener('pointermove', extendPlacement, { signal });
    window.addEventListener('pointerup', finishPlacement, { signal });
    window.addEventListener(
      'pointercancel',
      (cancel) => {
        if (cancel.pointerId === pointerId) dropPlacement();
      },
      { signal },
    );
    window.addEventListener('blur', dropPlacement, { signal });
  }

  function worldPointer(): Point | null {
    return stageRef.current?.getRelativePointerPosition() ?? null;
  }

  function sendCursor(point: Point | null): void {
    const now = performance.now();
    if (point && now - cursorSentAt.current < CURSOR_INTERVAL_MS) return;
    cursorSentAt.current = now;
    awareness.setLocalStateField('cursor', point);
  }

  function createAt(event: PointerEvent, point: Point, kind: Tool): void {
    if (!CREATION_TOOLS.has(kind)) return;
    if (isDragTool(kind)) startPlacement(event, point, kind);
    else place(kind as ShapeTool, point);
  }

  /** `at` is the centre for a shape of the default size, or the exact box. */
  function place(kind: ShapeTool, at: Point | Box, variant?: Variant): void {
    undoManager.stopCapturing();
    const id = createShape(doc, kind, at, userId, variant);
    undoManager.stopCapturing();
    onSelectionChange([id]);
    onToolDone();
    // Notes and text are made to be written on straight away.
    if (kind === 'sticky' || kind === 'text') onEditingChange(id);
  }

  // For a release, which is heard by a listener added renders earlier.
  const placeRef = useRef(place);
  useLayoutEffect(() => {
    placeRef.current = place;
  });

  // ---- stage events -----------------------------------------------------------------------

  /** The selected frame whose inside is under the pointer, the topmost if there are several. */
  function selectedFrameAt(position: Point): BoardObject | undefined {
    return objects.findLast((object) => {
      if (object.type !== 'frame' || !selectionRef.current.includes(object.id)) return false;
      const node = nodes.current.get(object.id);
      if (!node?.draggable()) return false;
      // In the frame's own coordinates, so that rotation is taken care of.
      const local = node.getAbsoluteTransform().copy().invert().point(position);
      return containsPoint({ x: 0, y: 0, w: object.w, h: object.h }, local);
    });
  }

  /** Starts Konva's own drag on the pressed frame, so the usual drag code takes over. */
  function dragPressedFrame(event: Konva.KonvaEventObject<PointerEvent>): void {
    const press = framePress.current;
    const stage = stageRef.current;
    if (!press || !stage) return;
    if (!(event.evt.buttons & 1)) {
      framePress.current = null; // released outside the canvas
      return;
    }
    const moved = Math.max(
      Math.abs(event.evt.clientX - press.event.clientX),
      Math.abs(event.evt.clientY - press.event.clientY),
    );
    if (moved < Konva.dragDistance) return;
    framePress.current = null;
    // The drag is measured from where the button went down, not from here.
    stage.setPointersPositions(press.event);
    nodes.current.get(press.id)?.startDrag(event);
    stage.setPointersPositions(event.evt);
  }

  function onStagePointerDown(event: Konva.KonvaEventObject<PointerEvent>): void {
    const stage = event.target.getStage();
    if (!stage) return;
    dragRef.current = null; // left over if the dragged object was deleted mid-drag
    setDragIds(NONE);
    framePress.current = null;
    commentPress.current = null;
    // So that moving or releasing over a pin still reaches the stage.
    (event.evt.target as Element).setPointerCapture?.(event.evt.pointerId);
    // Panning starts anywhere, over objects too.
    if (spaceHeld.current || event.evt.button === 1) {
      // Keeps focus where it is, so a pan does not close the text editor.
      event.evt.preventDefault();
      panRef.current = { active: true };
      return;
    }
    if (activeTool === 'draw') {
      if (event.evt.button !== 0) return;
      event.evt.preventDefault();
      onEditingChange(null);
      startStroke(event.evt);
      return;
    }
    if (event.target !== stage) return;
    const point = worldPointer();
    if (!point) return;

    onEditingChange(null);

    if (activeTool === 'comment') {
      pressForComment(event.evt, null);
      return;
    }
    if (activeTool === 'select') {
      const position = stage.getPointerPosition();
      const frame =
        event.evt.button === 0 && !event.evt.shiftKey && position
          ? selectedFrameAt(position)
          : undefined;
      if (frame) {
        framePress.current = { id: frame.id, event: event.evt };
        return;
      }
      if (!event.evt.shiftKey) onSelectionChange([]);
      marqueeStart.current = point;
      setMarquee({ x: point.x, y: point.y, w: 0, h: 0 });
      return;
    }
    if (activeTool === 'connector') {
      setPending(null);
      return;
    }
    createAt(event.evt, point, activeTool);
  }

  function pressForComment(event: PointerEvent, objectId: string | null): void {
    if (event.button !== 0) return;
    const { pointerId, clientX, clientY } = event;
    commentPress.current = { pointerId, clientX, clientY, objectId };
  }

  /** Forgets a press that has turned into a drag. */
  function checkCommentPress(event: PointerEvent): void {
    const press = commentPress.current;
    if (!press || press.pointerId !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY);
    if (moved >= Konva.dragDistance) commentPress.current = null;
  }

  function onStagePointerMove(event: Konva.KonvaEventObject<PointerEvent>): void {
    const stage = stageRef.current;
    if (!stage) return;
    if (panRef.current.active) {
      suspendHits();
      stage.position({
        x: stage.x() + event.evt.movementX,
        y: stage.y() + event.evt.movementY,
      });
      viewChanged();
      placeEditor();
      placePins();
      return;
    }
    checkCommentPress(event.evt);
    dragPressedFrame(event);
    const point = worldPointer();
    if (!point) return;
    sendCursor(point);
    if (marqueeStart.current) {
      const start = marqueeStart.current;
      setMarquee(normalizeRect(start.x, start.y, point.x, point.y));
    }
    if (pending) setPointer(point);
  }

  function onStagePointerUp(event: Konva.KonvaEventObject<PointerEvent>): void {
    if (panRef.current.active) resumeHits();
    panRef.current = { active: false };
    checkCommentPress(event.evt);
    const press = commentPress.current;
    commentPress.current = null;
    const released = worldPointer();
    if (press?.pointerId === event.evt.pointerId && activeTool === 'comment' && released) {
      onDraft({ x: released.x, y: released.y, objectId: press.objectId });
      onToolDone();
      return;
    }
    // Never moved, so it was a click on empty space.
    if (framePress.current) {
      framePress.current = null;
      onSelectionChange([]);
      return;
    }
    const start = marqueeStart.current;
    marqueeStart.current = null;
    setMarquee(null);
    if (!start || !marquee) return;

    // A click on empty space (no real drag) clears the selection, and a click inside a frame
    // does not select the frame, since its inside is not hittable.
    if (marquee.w < 3 && marquee.h < 3) return;

    const ids = objects
      .filter((object) => {
        const box =
          object.type === 'connector'
            ? connectorShapes.has(object.id)
              ? pointsBox(connectorShapes.get(object.id)!)
              : null
            : boxOf(object);
        return box !== null && intersects(marquee, box);
      })
      .map((object) => object.id);
    const merged = event.evt.shiftKey ? [...new Set([...selectionRef.current, ...ids])] : ids;
    onSelectionChange(merged);
  }

  // ---- view -------------------------------------------------------------------------------

  // While panning or zooming the objects are not hit-tested, which spares drawing the hit canvas.
  const resumeHits = useCallback(() => {
    window.clearTimeout(gestureTimer.current);
    const layer = layerRef.current;
    if (!layer || layer.listening()) return;
    layer.listening(true);
    layer.drawHit();
  }, []);

  const suspendHits = useCallback(() => {
    window.clearTimeout(gestureTimer.current);
    layerRef.current?.listening(false);
    gestureTimer.current = window.setTimeout(resumeHits, GESTURE_END_MS);
  }, [resumeHits]);

  useEffect(() => () => window.clearTimeout(gestureTimer.current), []);

  /** Moves and zooms the stage. Every change of view but a pointer pan comes through here. */
  const setView = useCallback(
    (view: View) => {
      const stage = stageRef.current;
      if (!stage) return;
      const zoomed = view.scale !== stage.scaleX();
      suspendHits();
      stage.scale({ x: view.scale, y: view.scale });
      stage.position({ x: view.x, y: view.y });
      viewChanged();
      // Nodes mounted later size their own grip.
      if (zoomed) for (const node of nodes.current.values()) scaleHandle(node);
      stage.batchDraw();
      placeEditor();
      placePins();
    },
    [placeEditor, placePins, suspendHits, viewChanged],
  );

  const onWheel = useCallback(
    (event: WheelEvent) => {
      event.preventDefault();
      const stage = stageRef.current;
      const pointerAt = stage?.getPointerPosition();
      if (!stage || !pointerAt) return;
      const view = { x: stage.x(), y: stage.y(), scale: stage.scaleX() };

      if (event.ctrlKey || event.metaKey) {
        // Pinch on a trackpad arrives as ctrl+wheel. Zoom keeps the point under the cursor fixed.
        const next = view.scale * Math.exp(-event.deltaY * 0.01);
        setView(zoomAbout(view, pointerAt, Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))));
      } else {
        setView({ ...view, x: view.x - event.deltaX, y: view.y - event.deltaY });
      }
    },
    [setView],
  );

  /** Zoom from the buttons, about the middle of the screen. */
  function zoomTo(scale: (current: number) => number): void {
    const stage = stageRef.current;
    if (!stage) return;
    const view = { x: stage.x(), y: stage.y(), scale: stage.scaleX() };
    const middle = { x: stage.width() / 2, y: stage.height() / 2 };
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale(view.scale)));
    setView(zoomAbout(view, middle, next));
  }

  function zoomToFit(): void {
    const content = contentBounds(objects, connectorShapes);
    if (!content) return;
    const limits = { min: MIN_ZOOM, max: MAX_ZOOM, padding: FIT_PADDING };
    setView(fitView(content, sizeRef.current, limits));
  }

  useImperativeHandle(
    handleRef,
    () => ({
      viewCentre: () => {
        const stage = stageRef.current;
        if (!stage) return null;
        const view = { x: stage.x(), y: stage.y(), scale: stage.scaleX() };
        return viewCentre(view, sizeRef.current);
      },
    }),
    [],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!focus || focused.current === focus.key || !container || size.width === 0) return;
    const ids = new Set(focus.ids);
    const content = contentBounds(
      objects.filter((object) => ids.has(object.id)),
      connectorShapes,
    );
    // Not marked as done: new objects arrive a frame after the request to show them.
    if (!content) return;
    focused.current = focus.key;
    // Measured now, as in bringIntoView. Never closer than 100%.
    const seen = {
      width: container.clientWidth,
      height: container.clientHeight - COVERED.top - COVERED.bottom,
    };
    const view = fitView(content, seen, { min: MIN_ZOOM, max: 1, padding: FIT_PADDING });
    setView({ ...view, y: view.y + COVERED.top });
  }, [focus, size, objects, connectorShapes, setView]);

  // Shift+1 fits the board on screen.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'Digit1' || !event.shiftKey || isTyping(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      zoomToFit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** Centres a pin that is more than `margin` short of being on screen, keeping the zoom. */
  const bringIntoView = useCallback(
    (id: string, margin: number) => {
      const stage = stageRef.current;
      const container = containerRef.current;
      const at = pinPositions()[pinData.current.pins.findIndex((pin) => pin.id === id)];
      if (!stage || !container || !at) return;
      // Measured now: the stage is still the old size while a panel is opening.
      const { clientWidth: width, clientHeight: height } = container;
      const seen =
        at.x >= margin && at.y >= margin && at.x <= width - margin && at.y <= height - margin;
      if (seen) return;
      setView({
        x: stage.x() + width / 2 - at.x,
        y: stage.y() + height / 2 - at.y,
        scale: stage.scaleX(),
      });
    },
    [pinPositions, setView],
  );

  // Brings a newly selected thread's pin into view, once. It waits for the thread and its object
  // to load, or the pin would be sought at the point the object has since left.
  useEffect(() => {
    if (selectedThreadId === null) {
      revealed.current = null;
      return;
    }
    const wanted = `${revealKey}:${selectedThreadId}`;
    if (revealed.current === wanted || size.width === 0) return;
    const pin = pins.find((candidate) => candidate.id === selectedThreadId);
    if (!pin) return;
    // The doc can be ahead of `objects`, which follows it a frame later.
    const { objectId } = pin;
    if (objectId !== null && !byId.has(objectId)) {
      if (!synced || getObjectsMap(doc).has(objectId)) return;
    }
    revealed.current = wanted;
    bringIntoView(pin.id, PIN_SIZE / 2);
  }, [selectedThreadId, revealKey, pins, byId, synced, size, doc, bringIntoView]);

  const focusPin = useCallback((id: string) => bringIntoView(id, 0), [bringIntoView]);

  const onEditorWheel = useCallback(
    (event: WheelEvent) => {
      // The stage has not seen this event, so it is told where the pointer is.
      stageRef.current?.setPointersPositions(event);
      onWheel(event);
    },
    [onWheel],
  );

  // ---- object events ----------------------------------------------------------------------

  function onObjectPointerDown(
    event: Konva.KonvaEventObject<PointerEvent>,
    object: BoardObject,
  ): void {
    if (spaceHeld.current || event.evt.button === 1) return; // let the stage pan
    if (activeTool === 'draw') return; // the stage draws, over objects too
    event.cancelBubble = true;
    dragRef.current = null;
    commentPress.current = null;
    if (activeTool === 'comment') {
      pressForComment(event.evt, object.id);
      return;
    }
    const point = worldPointer();
    if (!point) return;

    if (activeTool === 'connector') {
      if (!boxes.has(object.id)) return; // connectors cannot be connected to
      const box = boxes.get(object.id)!;
      if (!pending) {
        setPending({ objectId: object.id, anchor: nearestAnchor(box, point) });
        setPointer(point);
        return;
      }
      if (pending.objectId === object.id) return;
      createConnector(
        doc,
        { objectId: pending.objectId, anchor: pending.anchor },
        { objectId: object.id, anchor: nearestAnchor(box, point) },
        point,
        userId,
      );
      setPending(null);
      onToolDone();
      return;
    }
    if (CREATION_TOOLS.has(activeTool)) {
      createAt(event.evt, point, activeTool);
      return;
    }
    if (activeTool !== 'select') return;

    const current = selectionRef.current;
    if (event.evt.shiftKey) {
      onSelectionChange(
        current.includes(object.id)
          ? current.filter((id) => id !== object.id)
          : [...current, object.id],
      );
    } else if (!current.includes(object.id)) {
      onSelectionChange([object.id]);
    }
  }

  function onObjectDoubleClick(object: BoardObject): void {
    if (!editable || spaceHeld.current || activeTool === 'draw' || activeTool === 'comment') return;
    onSelectionChange([object.id]);
    openEditor(object.id);
  }

  function onObjectDragStart(event: Konva.KonvaEventObject<DragEvent>, object: BoardObject): void {
    if (spaceHeld.current) {
      event.target.stopDrag();
      return;
    }
    // The transformer drags every selected node, so each one fires these events. The first
    // node leads and carries the rest.
    if (dragRef.current) return;
    const current = selectionRef.current;
    const direct = current.includes(object.id) ? current : [object.id];
    if (!current.includes(object.id)) onSelectionChange([object.id]);

    const moving = movingSet(objects, direct);
    const start = new Map<string, Point>();
    for (const id of moving) {
      // A connector is derived from its ends, so it is never moved itself. A frame's child off
      // screen has no node, so its own position is where it starts.
      const current = byId.get(id);
      if (!current || current.type === 'connector') continue;
      const node = nodes.current.get(id);
      start.set(id, node ? { x: node.x(), y: node.y() } : { x: current.x, y: current.y });
    }
    dragRef.current = { leaderId: object.id, direct, moving, start, offset: { x: 0, y: 0 } };
    const moved = new Set(moving);
    for (const connector of objects) {
      const { from, to } = connector;
      if ((from && moved.has(from.objectId)) || (to && moved.has(to.objectId))) {
        moved.add(connector.id);
      }
    }
    setDragIds(moved);
    undoManager.stopCapturing();
  }

  function onObjectDragMove(_event: Konva.KonvaEventObject<DragEvent>, object: BoardObject): void {
    const drag = dragRef.current;
    if (!drag || drag.leaderId !== object.id) return;
    const leader = nodes.current.get(object.id);
    const origin = drag.start.get(object.id);
    if (!leader || !origin) return;
    const dx = leader.x() - origin.x;
    const dy = leader.y() - origin.y;
    drag.offset = { x: dx, y: dy };

    for (const [id, start] of drag.start) {
      if (id !== object.id) nodes.current.get(id)?.position({ x: start.x + dx, y: start.y + dy });
    }
    // Connectors follow their shapes while the drag is in progress.
    const moved = new Set(drag.moving);
    for (const connector of objects) {
      if (connector.type !== 'connector' || !connector.from || !connector.to) continue;
      if (!moved.has(connector.from.objectId) && !moved.has(connector.to.objectId)) continue;
      const points = connectorPoints(connector, (id) => {
        const start = drag.start.get(id);
        const box = boxes.get(id);
        return start && box ? { ...box, x: start.x + dx, y: start.y + dy } : box;
      });
      const shapeNode = nodes.current.get(connector.id) as Konva.Arrow | undefined;
      if (points && shapeNode) shapeNode.points(points);
    }
    stageRef.current?.batchDraw();
    placePins();
  }

  function onObjectDragEnd(_event: Konva.KonvaEventObject<DragEvent>, object: BoardObject): void {
    const drag = dragRef.current;
    if (!drag || drag.leaderId !== object.id) return;
    dragRef.current = null;
    setDragIds(NONE);
    const leader = nodes.current.get(object.id);
    const origin = drag.start.get(object.id);
    if (!leader || !origin) return;
    const dx = leader.x() - origin.x;
    const dy = leader.y() - origin.y;

    const moves: Move[] = [];
    for (const [id, start] of drag.start) {
      if (byId.has(id)) moves.push({ id, x: start.x + dx, y: start.y + dy });
    }

    // A dropped shape joins the frame under its centre, or leaves the frame it was in.
    const still = objects.filter((candidate) => !drag.moving.includes(candidate.id));
    for (const id of drag.direct) {
      const move = moves.find((candidate) => candidate.id === id);
      const current = byId.get(id);
      if (!move || !current || current.type === 'frame' || current.type === 'connector') continue;
      // Its frame moved with it, so it is still inside.
      if (current.parentId && drag.moving.includes(current.parentId)) continue;
      const frame = frameAt(still, centreOf({ ...current, x: move.x, y: move.y }));
      const parentId = frame?.id ?? null;
      if (parentId !== current.parentId) move.parentId = parentId;
    }

    moveObjects(doc, moves);
    undoManager.stopCapturing();
  }

  /** A resize is stored as a new size, and the node's scale goes back to 1. */
  function onTransformEnd(): void {
    const transformer = transformerRef.current;
    if (!transformer) return;
    const patches = [];
    for (const node of transformer.nodes()) {
      const object = byId.get(node.id());
      if (!object || object.type === 'connector') continue;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);
      scaleHandle(node);
      // A drawing may be flat, as a straight line is.
      const least = object.type === 'draw' ? 1 : MIN_SIDE;
      patches.push({
        id: object.id,
        patch: {
          x: node.x(),
          y: node.y(),
          w: Math.max(least, object.w * scaleX),
          h: Math.max(least, object.h * scaleY),
          rotation: node.rotation(),
        },
      });
    }
    undoManager.stopCapturing();
    resizeObjects(doc, patches);
    undoManager.stopCapturing();
  }

  // ---- render -----------------------------------------------------------------------------

  // Stable handlers for the memoized nodes, calling whatever is current.
  const latest = useRef<PointerHandlers | null>(null);
  useLayoutEffect(() => {
    latest.current = {
      onPointerDown: onObjectPointerDown,
      onDoubleClick: onObjectDoubleClick,
      onDragStart: onObjectDragStart,
      onDragMove: onObjectDragMove,
      onDragEnd: onObjectDragEnd,
    };
  });
  const [handlers] = useState<PointerHandlers>(() => ({
    onPointerDown: (event, object) => latest.current?.onPointerDown(event, object),
    onDoubleClick: (object) => latest.current?.onDoubleClick(object),
    onDragStart: (event, object) => latest.current?.onDragStart(event, object),
    onDragMove: (event, object) => latest.current?.onDragMove(event, object),
    onDragEnd: (event, object) => latest.current?.onDragEnd(event, object),
  }));

  const pinClick = useRef(onPinClick);
  useLayoutEffect(() => {
    pinClick.current = onPinClick;
  });
  const clickPin = useCallback((id: string) => pinClick.current(id), []);

  const editorLayout = editing && textLayout(editing, palette, connectorShapes.get(editing.id));

  const cursorStyle: CSSProperties = {
    cursor: spaceDown ? 'grab' : activeTool === 'select' ? 'default' : 'crosshair',
    width: '100%',
    height: '100%',
    position: 'relative',
    overflow: 'hidden',
    // A finger draws rather than scrolls.
    touchAction: activeTool === 'draw' || isDragTool(activeTool) ? 'none' : undefined,
  };

  const pendingStart = pending
    ? boxes.get(pending.objectId) && anchorPoint(boxes.get(pending.objectId)!, pending.anchor)
    : null;

  return (
    // Before Konva hit-tests a press, which may come in the middle of a wheel gesture.
    <div
      ref={containerRef}
      className="board-dots"
      style={cursorStyle}
      onPointerDownCapture={resumeHits}
    >
      {size.width > 0 && size.height > 0 && (
        <Stage
          ref={stageRef}
          width={size.width}
          height={size.height}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerUp}
          onPointerLeave={() => setPointer(null)}
          onMouseLeave={() => sendCursor(null)}
          onWheel={(event) => onWheel(event.evt)}
          onContextMenu={(event) => event.evt.preventDefault()}
        >
          <ObjectsLayer
            ref={layerRef}
            items={items}
            paths={connectorShapes}
            selected={selected}
            editingId={editingKey}
            palette={palette}
            draggable={editable && activeTool === 'select'}
            showHandle={editable && activeTool === 'select'}
            register={register}
            handlers={handlers}
            onCommit={onNodesCommitted}
          />

          <Layer>
            <Transformer
              ref={transformerRef}
              // While typing, the border stays but the handles go.
              rotateEnabled={!editing}
              resizeEnabled={canResize}
              listening={!spaceDown && activeTool !== 'draw' && activeTool !== 'comment'}
              keepRatio={false}
              // A gap, so that the outline also shows on an object of the accent's colour.
              padding={5}
              borderStroke={palette.accent}
              anchorStroke={palette.accent}
              anchorFill={palette.handleFill}
              // No shrinking below MIN_SIDE, but a flat drawing may already be thinner.
              boundBoxFunc={(oldBox, newBox) =>
                (newBox.width < MIN_SIDE && newBox.width < oldBox.width) ||
                (newBox.height < MIN_SIDE && newBox.height < oldBox.height)
                  ? oldBox
                  : newBox
              }
              onTransform={placePins}
              onTransformEnd={onTransformEnd}
            />
            {/* The stroke in progress, drawn directly through its ref. */}
            <Line ref={previewRef} visible={false} listening={false} />
            {/* The outline of the shape being dragged out, likewise. */}
            <Rect
              ref={rectPreviewRef}
              visible={false}
              listening={false}
              fill={palette.accentWash}
              stroke={palette.accent}
              strokeWidth={1}
              strokeScaleEnabled={false}
            />
            <Ellipse
              ref={ellipsePreviewRef}
              radiusX={0}
              radiusY={0}
              visible={false}
              listening={false}
              fill={palette.accentWash}
              stroke={palette.accent}
              strokeWidth={1}
              strokeScaleEnabled={false}
            />
            {marquee && (
              <Rect
                x={marquee.x}
                y={marquee.y}
                width={marquee.w}
                height={marquee.h}
                fill={palette.accentWash}
                stroke={palette.accent}
                strokeWidth={1}
                dash={[4, 4]}
                listening={false}
              />
            )}
            {pendingStart && pointer && (
              <Arrow
                points={[pendingStart.x, pendingStart.y, pointer.x, pointer.y]}
                stroke={palette.accent}
                fill={palette.accent}
                dash={[6, 4]}
                pointerLength={8}
                pointerWidth={7}
                listening={false}
              />
            )}
          </Layer>

          <Layer listening={false}>
            {peers
              .filter((peer) => !peer.isSelf)
              .map((peer) => (
                <Group key={peer.clientId}>
                  {peer.selection.map((id) => {
                    const box = boxes.get(id);
                    return box ? (
                      <OutlineRect
                        key={id}
                        x={box.x}
                        y={box.y}
                        w={box.w}
                        h={box.h}
                        color={peer.color}
                      />
                    ) : null;
                  })}
                  {peer.cursor && (
                    <Group x={peer.cursor.x} y={peer.cursor.y}>
                      <Shape
                        fill={peer.color}
                        stroke={palette.cursorOutline}
                        strokeWidth={1}
                        sceneFunc={(ctx, shape) => {
                          ctx.beginPath();
                          ctx.moveTo(0, 0);
                          ctx.lineTo(0, 16);
                          ctx.lineTo(4, 12);
                          ctx.lineTo(7, 19);
                          ctx.lineTo(9, 18);
                          ctx.lineTo(6, 11);
                          ctx.lineTo(11, 11);
                          ctx.closePath();
                          ctx.fillStrokeShape(shape);
                        }}
                      />
                      <Rect
                        x={12}
                        y={14}
                        width={peer.name.length * 7 + 12}
                        height={18}
                        fill={peer.color}
                        cornerRadius={4}
                      />
                      <Text
                        x={18}
                        y={17}
                        text={peer.name}
                        fontSize={12}
                        fill={palette.onPeerColor}
                        fontFamily="system-ui, sans-serif"
                      />
                    </Group>
                  )}
                </Group>
              ))}
          </Layer>
        </Stage>
      )}

      <CommentPins
        pins={pins}
        overlayRef={pinsRef}
        onWheel={onEditorWheel}
        onPinClick={clickPin}
        onPinFocus={focusPin}
      />

      <ZoomControls
        narrow={size.width < ZOOM_BESIDE_TOOLBAR}
        labelRef={zoomLabelRef}
        onZoomOut={() => zoomTo((scale) => scale / ZOOM_STEP)}
        onZoomIn={() => zoomTo((scale) => scale * ZOOM_STEP)}
        onReset={() => zoomTo(() => 1)}
        onFit={zoomToFit}
      />

      {editing && editorLayout && (
        <TextEditor
          key={editing.id}
          doc={doc}
          id={editing.id}
          layout={editorLayout}
          wrapperRef={editorRef}
          onWheel={onEditorWheel}
          // Only its own editing: a click may already have opened the next one.
          onClose={() => onEditingChange((current) => (current === editing.id ? null : current))}
        />
      )}
    </div>
  );
}
