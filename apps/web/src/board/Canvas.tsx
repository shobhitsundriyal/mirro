// The board canvas: a Konva stage with three layers (objects, tools, presence). Pan and zoom
// are applied to the stage directly, not through React state, so a pan does not re-render shapes.
import type { BoardObject } from '@mirro/shared';
import type Konva from 'konva';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Arrow, Group, Layer, Rect, Shape, Stage, Text, Transformer } from 'react-konva';
import type { Anchor } from '@mirro/shared';

import {
  anchorPoint,
  boxOf,
  connectorPoints,
  containsPoint,
  intersects,
  nearestAnchor,
  normalizeRect,
  pointsBox,
  type Box,
  type Point,
} from './geometry';
import { ConnectorNode, ObjectNode, OutlineRect } from './shapes';
import type { Peer } from './presence';
import { createConnector, createShape, moveObjects, updateFields, type Move } from './ops';
import type { BoardSession } from './useBoardSession';

export type Tool = 'select' | 'sticky' | 'rect' | 'ellipse' | 'text' | 'frame' | 'connector';

const CREATION_TOOLS = new Set<Tool>(['sticky', 'rect', 'ellipse', 'text', 'frame']);
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const CURSOR_INTERVAL_MS = 33; // about 30 Hz

export interface Pending {
  objectId: string;
  anchor: Anchor;
}

interface EditorState {
  id: string;
  box: Box;
}

interface DragState {
  leaderId: string;
  /** Objects the user grabbed, as selected. */
  direct: string[];
  /** Everything that moves: the grabbed objects plus the children of any grabbed frame. */
  moving: string[];
  start: Map<string, Point>;
}

export interface CanvasProps {
  session: BoardSession;
  objects: BoardObject[];
  peers: Peer[];
  editable: boolean;
  tool: Tool;
  onToolDone: () => void;
  selection: string[];
  onSelectionChange: (ids: string[]) => void;
  editingId: string | null;
  onEditingChange: (id: string | null) => void;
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

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const nodes = useRef(new Map<string, Konva.Node>());
  const dragRef = useRef<DragState | null>(null);
  const marqueeStart = useRef<Point | null>(null);
  const panRef = useRef<{ active: boolean }>({ active: false });
  const spaceHeld = useRef(false);
  const cursorSentAt = useRef(0);
  const selectionRef = useRef(selection);

  const [size, setSize] = useState({ width: 0, height: 0 });
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [pointer, setPointer] = useState<Point | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);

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
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !isTyping(event.target)) {
        event.preventDefault();
        spaceHeld.current = true;
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeld.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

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

  const register = useCallback((id: string, node: Konva.Node | null) => {
    if (node) nodes.current.set(id, node);
    else nodes.current.delete(id);
  }, []);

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

  /** Opens the text editor over an object. Enter and double-click both come through here. */
  const openEditor = useCallback(
    (id: string) => {
      const node = nodes.current.get(id);
      if (!node) return;
      const rect = node.getClientRect();
      setEditor({
        id,
        box: { x: rect.x, y: rect.y, w: Math.max(rect.width, 160), h: Math.max(rect.height, 48) },
      });
      onEditingChange(id);
    },
    [onEditingChange],
  );

  // Enter edits the single selected object, as double-click does.
  useEffect(() => {
    if (!editable) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        event.key !== 'Enter' ||
        editingId ||
        (target instanceof HTMLElement && ['INPUT', 'TEXTAREA'].includes(target.tagName))
      ) {
        return;
      }
      const current = selectionRef.current;
      if (current.length !== 1) return;
      event.preventDefault();
      openEditor(current[0]!);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editable, editingId, openEditor]);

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
    const id = createShape(doc, kind as Exclude<Tool, 'select' | 'connector'>, point, userId);
    onSelectionChange([id]);
    onToolDone();
  }

  // ---- stage events -----------------------------------------------------------------------

  function onStagePointerDown(event: Konva.KonvaEventObject<PointerEvent>): void {
    const stage = event.target.getStage();
    if (!stage || event.target !== stage) return;
    const point = worldPointer();
    if (!point) return;

    onEditingChange(null);

    if (spaceHeld.current || event.evt.button === 1) {
      panRef.current = { active: true };
      return;
    }
    if (activeTool === 'select') {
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
      return;
    }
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

  function onWheel(event: Konva.KonvaEventObject<WheelEvent>): void {
    event.evt.preventDefault();
    const stage = stageRef.current;
    const pointerAt = stage?.getPointerPosition();
    if (!stage || !pointerAt) return;

    if (event.evt.ctrlKey || event.evt.metaKey) {
      // Pinch on a trackpad arrives as ctrl+wheel. Zoom keeps the point under the cursor fixed.
      const oldScale = stage.scaleX();
      const origin = {
        x: (pointerAt.x - stage.x()) / oldScale,
        y: (pointerAt.y - stage.y()) / oldScale,
      };
      const next = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, oldScale * Math.exp(-event.evt.deltaY * 0.01)),
      );
      stage.scale({ x: next, y: next });
      stage.position({ x: pointerAt.x - origin.x * next, y: pointerAt.y - origin.y * next });
    } else {
      stage.position({ x: stage.x() - event.evt.deltaX, y: stage.y() - event.evt.deltaY });
    }
    stage.batchDraw();
  }

  // ---- object events ----------------------------------------------------------------------

  function onObjectPointerDown(
    event: Konva.KonvaEventObject<PointerEvent>,
    object: BoardObject,
  ): void {
    if (spaceHeld.current) return; // let the stage pan
    event.cancelBubble = true;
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
    if (!editable) return;
    onSelectionChange([object.id]);
    openEditor(object.id);
  }

  /** Every object that moves with the grabbed ones: a frame carries its children. */
  function movingSet(grabbed: string[]): string[] {
    const result = new Set(grabbed);
    for (const id of grabbed) {
      if (byId.get(id)?.type !== 'frame') continue;
      for (const object of objects) {
        if (object.parentId === id) result.add(object.id);
      }
    }
    return [...result];
  }

  function onObjectDragStart(event: Konva.KonvaEventObject<DragEvent>, object: BoardObject): void {
    if (spaceHeld.current) {
      event.target.stopDrag();
      return;
    }
    const current = selectionRef.current;
    const direct = current.includes(object.id) ? current : [object.id];
    if (!current.includes(object.id)) onSelectionChange([object.id]);

    const moving = movingSet(direct);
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
    dragRef.current = null;
    if (!drag || drag.leaderId !== object.id) return;

    const moves: Move[] = [];
    for (const id of drag.moving) {
      const node = nodes.current.get(id);
      if (node) moves.push({ id, x: node.x(), y: node.y() });
    }

    // A dropped shape joins the frame under its centre, or leaves the frame it was in.
    const frames = objects
      .filter((candidate) => candidate.type === 'frame' && !drag.moving.includes(candidate.id))
      .reverse();
    for (const id of drag.direct) {
      const move = moves.find((candidate) => candidate.id === id);
      const current = byId.get(id);
      if (!move || !current || current.type === 'frame' || current.type === 'connector') continue;
      const centre = { x: move.x + current.w / 2, y: move.y + current.h / 2 };
      const frame = frames.find((candidate) => containsPoint(boxOf(candidate), centre));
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
    undoManager.stopCapturing();
    for (const node of transformer.nodes()) {
      const object = byId.get(node.id());
      if (!object || object.type === 'connector') continue;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);
      updateFields(doc, object.id, {
        x: node.x(),
        y: node.y(),
        w: Math.max(10, object.w * scaleX),
        h: Math.max(10, object.h * scaleY),
        rotation: node.rotation(),
      });
    }
    undoManager.stopCapturing();
  }

  // ---- render -----------------------------------------------------------------------------

  const draggable = editable && activeTool === 'select';
  const selected = new Set(selection);
  const frames = objects.filter((object) => object.type === 'frame');
  const connectors = objects.filter((object) => object.type === 'connector');
  const shapes = objects.filter((object) => object.type !== 'frame' && object.type !== 'connector');

  const cursorStyle: CSSProperties = {
    cursor: activeTool === 'select' ? 'default' : 'crosshair',
    width: '100%',
    height: '100%',
    position: 'relative',
    overflow: 'hidden',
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
          onWheel={onWheel}
          onContextMenu={(event) => event.evt.preventDefault()}
        >
          <Layer>
            {frames.map((object) => (
              <ObjectNode
                key={object.id}
                object={object}
                selected={selected.has(object.id)}
                draggable={draggable}
                register={register}
                onPointerDown={onObjectPointerDown}
                onDoubleClick={onObjectDoubleClick}
                onDragStart={onObjectDragStart}
                onDragMove={onObjectDragMove}
                onDragEnd={onObjectDragEnd}
              />
            ))}
            {connectors.map((object) => {
              const points = connectorShapes.get(object.id);
              if (!points) return null; // dangling: one end was deleted
              return (
                <ConnectorNode
                  key={object.id}
                  object={object}
                  points={points}
                  selected={selected.has(object.id)}
                  register={register}
                  onPointerDown={onObjectPointerDown}
                  onDoubleClick={onObjectDoubleClick}
                />
              );
            })}
            {shapes.map((object) => (
              <ObjectNode
                key={object.id}
                object={object}
                selected={selected.has(object.id)}
                draggable={draggable}
                register={register}
                onPointerDown={onObjectPointerDown}
                onDoubleClick={onObjectDoubleClick}
                onDragStart={onObjectDragStart}
                onDragMove={onObjectDragMove}
                onDragEnd={onObjectDragEnd}
              />
            ))}
          </Layer>

          <Layer>
            <Transformer
              ref={transformerRef}
              rotateEnabled
              keepRatio={false}
              borderStroke="#2563eb"
              anchorStroke="#2563eb"
              anchorFill="#ffffff"
              boundBoxFunc={(oldBox, newBox) =>
                newBox.width < 10 || newBox.height < 10 ? oldBox : newBox
              }
              onTransformEnd={onTransformEnd}
            />
            {marquee && (
              <Rect
                x={marquee.x}
                y={marquee.y}
                width={marquee.w}
                height={marquee.h}
                fill="rgba(37, 99, 235, 0.08)"
                stroke="#2563eb"
                strokeWidth={1}
                dash={[4, 4]}
                listening={false}
              />
            )}
            {pendingStart && pointer && (
              <Arrow
                points={[pendingStart.x, pendingStart.y, pointer.x, pointer.y]}
                stroke="#2563eb"
                fill="#2563eb"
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
                        stroke="#ffffff"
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
                        fill="#ffffff"
                        fontFamily="system-ui, sans-serif"
                      />
                    </Group>
                  )}
                </Group>
              ))}
          </Layer>
        </Stage>
      )}

      {editingId && editor?.id === editingId && byId.get(editingId) && (
        <textarea
          key={editingId}
          autoFocus
          defaultValue={byId.get(editingId)?.text ?? ''}
          onChange={(event) => updateFields(doc, editingId, { text: event.target.value })}
          onKeyDown={(event) => {
            if (
              event.key === 'Escape' ||
              ((event.metaKey || event.ctrlKey) && event.key === 'Enter')
            ) {
              onEditingChange(null);
            }
          }}
          onBlur={() => onEditingChange(null)}
          style={{
            position: 'absolute',
            left: editor.box.x,
            top: editor.box.y,
            width: editor.box.w,
            height: editor.box.h,
            boxSizing: 'border-box',
            padding: 10,
            font: '16px system-ui, sans-serif',
            color: '#1f2937',
            background: 'rgba(255, 255, 255, 0.95)',
            border: '2px solid #2563eb',
            borderRadius: 4,
            resize: 'none',
            outline: 'none',
          }}
        />
      )}
    </div>
  );
}
