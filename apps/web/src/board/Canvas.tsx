// The board canvas: a Konva stage with three layers (objects, tools, presence). Pan and zoom
// are applied to the stage directly, not through React state, so a pan does not re-render shapes.
import type { BoardObject } from '@mirro/shared';
import Konva from 'konva';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { Arrow, Group, Layer, Line, Rect, Shape, Stage, Text, Transformer } from 'react-konva';
import type { Anchor } from '@mirro/shared';

import {
  anchorPoint,
  boxOf,
  centreOf,
  connectorPoints,
  containsPoint,
  intersects,
  nearestAnchor,
  normalizeRect,
  normalizeStroke,
  pointsBox,
  simplifyStroke,
  type Box,
  type Point,
} from './geometry';
import { useTheme } from '../theme';
import { PALETTES, penColor } from './palette';
import { asLine, ConnectorNode, ObjectNode, OutlineRect, penStyle, scaleHandle } from './shapes';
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
} from './ops';
import { textLayout } from './text-layout';
import { TextEditor } from './TextEditor';
import type { BoardSession } from './useBoardSession';

export type Tool =
  'select' | 'sticky' | 'rect' | 'ellipse' | 'text' | 'frame' | 'connector' | 'draw';
type ShapeTool = 'sticky' | 'rect' | 'ellipse' | 'text' | 'frame';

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

const MAX_STROKE_POINTS = 2000;

const CREATION_TOOLS = new Set<Tool>(['sticky', 'rect', 'ellipse', 'text', 'frame']);
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const CURSOR_INTERVAL_MS = 33; // about 30 Hz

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
}

/** A press inside a selected frame, which becomes a drag of it once the pointer moves. */
interface FramePress {
  id: string;
  event: PointerEvent;
}

export interface CanvasProps {
  session: BoardSession;
  objects: BoardObject[];
  peers: Peer[];
  editable: boolean;
  tool: Tool;
  pen: Pen;
  onToolDone: () => void;
  selection: string[];
  onSelectionChange: (ids: string[]) => void;
  editingId: string | null;
  onEditingChange: Dispatch<SetStateAction<string | null>>;
  pending: Pending | null;
  onPendingChange: (pending: Pending | null) => void;
}

export function Canvas(props: CanvasProps) {
  const {
    session,
    objects,
    peers,
    editable,
    tool,
    pen,
    onToolDone,
    selection,
    onSelectionChange,
    editingId,
    onEditingChange,
    pending,
    onPendingChange: setPending,
  } = props;
  const { doc, awareness, undoManager } = session;
  const userId = session.user.id;
  const palette = PALETTES[useTheme()];

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const previewRef = useRef<Konva.Line>(null);
  const strokeRef = useRef<Stroke | null>(null);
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

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [pointer, setPointer] = useState<Point | null>(null);

  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);

  const activeTool: Tool = editable ? tool : 'select';

  // Resize with the container.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Space held means "pan": the objects stop reacting to the drag.
  useEffect(() => {
    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA'].includes(target.tagName));
    const hold = (held: boolean) => {
      spaceHeld.current = held;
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
    };
  }, []);

  // A grip can vanish from under the pointer, which then never leaves it.
  useEffect(() => {
    const container = stageRef.current?.container();
    if (container) container.style.cursor = '';
  }, [activeTool, spaceDown]);

  // The awareness selection follows the local selection.
  useEffect(() => {
    awareness.setLocalStateField('selection', selection);
  }, [awareness, selection]);

  const byId = useMemo(() => new Map(objects.map((object) => [object.id, object])), [objects]);

  const boxes = useMemo(() => {
    const result = new Map<string, Box>();
    for (const object of objects) {
      if (object.type !== 'connector') result.set(object.id, boxOf(object));
    }
    return result;
  }, [objects]);

  // Connectors are derived from their anchors each render, never stored.
  const connectorShapes = useMemo(() => {
    const result = new Map<string, number[]>();
    for (const object of objects) {
      if (object.type !== 'connector') continue;
      const points = connectorPoints(object, (id) => boxes.get(id));
      if (points) result.set(object.id, points);
    }
    return result;
  }, [objects, boxes]);

  /** Lays the text editor over its object, following pan, zoom and rotation. */
  const placeEditor = useCallback(() => {
    const element = editorRef.current;
    const node = element && nodes.current.get(element.dataset.objectId ?? '');
    if (!element || !node) return;
    element.style.transform = `matrix(${node.getAbsoluteTransform().getMatrix().join(',')})`;
    element.style.opacity = '1';
  }, []);

  useLayoutEffect(placeEditor);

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

  // The transformer follows the selection (shapes only; connectors are not resized).
  useEffect(() => {
    const transformer = transformerRef.current;
    if (!transformer) return;
    const targets = editable
      ? selection
          .filter((id) => byId.get(id) && byId.get(id)?.type !== 'connector')
          .map((id) => nodes.current.get(id))
          .filter((node): node is Konva.Node => Boolean(node))
      : [];
    transformer.nodes(targets);
    transformer.getLayer()?.batchDraw();
  }, [selection, objects, editable, byId]);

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

  function extendStroke(event: PointerEvent): void {
    const stroke = strokeRef.current;
    const stage = stageRef.current;
    if (!stroke || !stage || event.pointerId !== stroke.pointerId) return;
    const bounds = stage.container().getBoundingClientRect();
    const x = (event.clientX - bounds.left - stage.x()) / stage.scaleX();
    const y = (event.clientY - bounds.top - stage.y()) / stage.scaleY();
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

  function worldPointer(): Point | null {
    return stageRef.current?.getRelativePointerPosition() ?? null;
  }

  function sendCursor(point: Point | null): void {
    const now = performance.now();
    if (point && now - cursorSentAt.current < CURSOR_INTERVAL_MS) return;
    cursorSentAt.current = now;
    awareness.setLocalStateField('cursor', point);
  }

  function createAt(point: Point, kind: Tool): void {
    if (!CREATION_TOOLS.has(kind)) return;
    undoManager.stopCapturing();
    const id = createShape(doc, kind as ShapeTool, point, userId);
    undoManager.stopCapturing();
    onSelectionChange([id]);
    onToolDone();
    // Notes and text are made to be written on straight away.
    if (kind === 'sticky' || kind === 'text') onEditingChange(id);
  }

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
    framePress.current = null;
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
    createAt(point, activeTool);
  }

  function onStagePointerMove(event: Konva.KonvaEventObject<PointerEvent>): void {
    const stage = stageRef.current;
    if (!stage) return;
    if (panRef.current.active) {
      stage.position({
        x: stage.x() + event.evt.movementX,
        y: stage.y() + event.evt.movementY,
      });
      placeEditor();
      return;
    }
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
    panRef.current = { active: false };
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

  const onWheel = useCallback(
    (event: WheelEvent) => {
      event.preventDefault();
      const stage = stageRef.current;
      const pointerAt = stage?.getPointerPosition();
      if (!stage || !pointerAt) return;

      if (event.ctrlKey || event.metaKey) {
        // Pinch on a trackpad arrives as ctrl+wheel. Zoom keeps the point under the cursor fixed.
        const oldScale = stage.scaleX();
        const origin = {
          x: (pointerAt.x - stage.x()) / oldScale,
          y: (pointerAt.y - stage.y()) / oldScale,
        };
        const next = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, oldScale * Math.exp(-event.deltaY * 0.01)),
        );
        stage.scale({ x: next, y: next });
        stage.position({ x: pointerAt.x - origin.x * next, y: pointerAt.y - origin.y * next });
        for (const node of nodes.current.values()) scaleHandle(node);
      } else {
        stage.position({ x: stage.x() - event.deltaX, y: stage.y() - event.deltaY });
      }
      stage.batchDraw();
      placeEditor();
    },
    [placeEditor],
  );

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
      createAt(point, activeTool);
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
    if (!editable || spaceHeld.current || activeTool === 'draw') return;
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
      const node = nodes.current.get(id);
      if (node) start.set(id, { x: node.x(), y: node.y() });
    }
    dragRef.current = { leaderId: object.id, direct, moving, start };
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

    for (const id of drag.moving) {
      if (id === object.id) continue;
      const node = nodes.current.get(id);
      const start = drag.start.get(id);
      if (node && start) node.position({ x: start.x + dx, y: start.y + dy });
    }
    // Connectors follow their shapes while the drag is in progress.
    const moved = new Set(drag.moving);
    for (const connector of objects) {
      if (connector.type !== 'connector' || !connector.from || !connector.to) continue;
      if (!moved.has(connector.from.objectId) && !moved.has(connector.to.objectId)) continue;
      const points = connectorPoints(connector, (id) => {
        const node = nodes.current.get(id);
        const box = boxes.get(id);
        return node && box ? { x: node.x(), y: node.y(), w: box.w, h: box.h } : box;
      });
      const shapeNode = nodes.current.get(connector.id) as Konva.Arrow | undefined;
      if (points && shapeNode) shapeNode.points(points);
    }
    stageRef.current?.batchDraw();
  }

  function onObjectDragEnd(_event: Konva.KonvaEventObject<DragEvent>, object: BoardObject): void {
    const drag = dragRef.current;
    if (!drag || drag.leaderId !== object.id) return;
    dragRef.current = null;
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
      const least = object.type === 'draw' ? 1 : 10;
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

  const draggable = editable && activeTool === 'select' && !spaceDown;
  const selected = new Set(selection);
  // Frames lie beneath everything; the rest, connectors included, stack in z order.
  const layered = [
    ...objects.filter((object) => object.type === 'frame'),
    ...objects.filter((object) => object.type !== 'frame'),
  ];
  const editing = editable && editingId ? byId.get(editingId) : undefined;
  const editorLayout = editing && textLayout(editing, palette, connectorShapes.get(editing.id));

  const cursorStyle: CSSProperties = {
    cursor: spaceDown ? 'grab' : activeTool === 'select' ? 'default' : 'crosshair',
    width: '100%',
    height: '100%',
    position: 'relative',
    overflow: 'hidden',
    // A finger draws rather than scrolls.
    touchAction: activeTool === 'draw' ? 'none' : undefined,
  };

  const pendingStart = pending
    ? boxes.get(pending.objectId) && anchorPoint(boxes.get(pending.objectId)!, pending.anchor)
    : null;

  return (
    <div ref={containerRef} style={cursorStyle}>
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
          <Layer>
            {layered.map((object) => {
              if (object.type === 'connector') {
                const points = connectorShapes.get(object.id);
                if (!points) return null; // dangling: one end was deleted
                return (
                  <ConnectorNode
                    key={object.id}
                    object={object}
                    points={points}
                    selected={selected.has(object.id)}
                    editing={editing?.id === object.id}
                    palette={palette}
                    register={register}
                    onPointerDown={onObjectPointerDown}
                    onDoubleClick={onObjectDoubleClick}
                  />
                );
              }
              return (
                <ObjectNode
                  key={object.id}
                  object={object}
                  selected={selected.has(object.id)}
                  editing={editing?.id === object.id}
                  palette={palette}
                  showHandle={editable && activeTool === 'select'}
                  draggable={draggable}
                  register={register}
                  onPointerDown={onObjectPointerDown}
                  onDoubleClick={onObjectDoubleClick}
                  onDragStart={onObjectDragStart}
                  onDragMove={onObjectDragMove}
                  onDragEnd={onObjectDragEnd}
                />
              );
            })}
          </Layer>

          <Layer>
            <Transformer
              ref={transformerRef}
              // While typing, the border stays but the handles go.
              rotateEnabled={!editing}
              resizeEnabled={!editing}
              listening={!spaceDown && activeTool !== 'draw'}
              keepRatio={false}
              borderStroke={palette.accent}
              anchorStroke={palette.accent}
              anchorFill={palette.handleFill}
              // No shrinking below 10, but a flat drawing may already be thinner.
              boundBoxFunc={(oldBox, newBox) =>
                (newBox.width < 10 && newBox.width < oldBox.width) ||
                (newBox.height < 10 && newBox.height < oldBox.height)
                  ? oldBox
                  : newBox
              }
              onTransformEnd={onTransformEnd}
            />
            {/* The stroke in progress, drawn directly through its ref. */}
            <Line ref={previewRef} visible={false} listening={false} />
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
