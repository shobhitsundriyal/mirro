// Our own shape components. Every board object type and variant is drawn here, on Konva
// primitives. Variants that Konva has no primitive for are drawn with a custom scene function.
import type { BoardObject } from '@mirro/shared';
import type Konva from 'konva';
import { memo } from 'react';
import { Arrow, Circle, Ellipse, Group, Line, Rect, Shape, Text } from 'react-konva';

import { applyDetail, LOD } from './lod';
import { MARKER_OPACITY, penColor, type Palette } from './palette';
import { stickyFill } from './sticky';
import { LINE_HEIGHT, textLayout, TEXT_FONT, type TextLayout } from './text-layout';

type Context = Konva.Context;
type ShapeNode = Konva.Shape;

/** Line width per variant of a drawing. */
export const PEN_WIDTHS: Record<string, number> = { thin: 2, default: 4, thick: 8, marker: 18 };

/** How a stroke of this variant and colour is drawn: the finished object and the live preview. */
export function penStyle(variant: string, color: string) {
  const width = PEN_WIDTHS[variant] ?? PEN_WIDTHS.default!;
  return {
    stroke: color,
    strokeWidth: width,
    opacity: variant === 'marker' ? MARKER_OPACITY : 1,
    hitStrokeWidth: Math.max(14, width),
    lineCap: 'round' as const,
    lineJoin: 'round' as const,
    tension: 0.3,
  };
}

/** A zero-length line is not painted, so a dot is a very short one. */
export const asLine = (points: number[]) =>
  points.length === 2 ? [points[0]!, points[1]!, points[0]! + 0.01, points[1]!] : points;

export type Register = (id: string, node: Konva.Node | null) => void;

/** Skips Konva's extra offscreen passes, which make no visible difference here. */
const CHEAP = { perfectDrawEnabled: false, shadowForStrokeEnabled: false };

/** The grip's size and gap from the frame, in screen pixels. */
const GRIP = 24;
const GRIP_GAP = 12;

/** Keeps a frame's grip one size on screen, whatever the zoom or a resize in progress. */
export function scaleHandle(node: Konva.Node): void {
  const handle = (node as Konva.Group).findOne?.('.frame-handle');
  if (!handle) return;
  const zoom = node.getStage()?.scaleX() ?? 1;
  handle.scale({ x: 1 / (zoom * node.scaleX()), y: 1 / (zoom * node.scaleY()) });
}

/**
 * The box the transformer resizes: the object's own w by h, without what is drawn outside it
 * (a frame's title and grip, an actor's label), so that a dragged corner follows the pointer.
 */
function boundsRect(
  this: Konva.Group,
  config: { skipTransform?: boolean; relativeTo?: Konva.Container } = {},
) {
  const body = this.findOne('.bounds');
  const w = body?.width() ?? 0;
  const h = body?.height() ?? 0;
  if (config.skipTransform) return { x: 0, y: 0, width: w, height: h };
  const transform = this.getAbsoluteTransform(config.relativeTo);
  const corners = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ].map((corner) => transform.point(corner));
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** A button left of a frame's top corner, to move the frame by. Its drag is the frame's. */
function FrameHandle({ palette }: { palette: Palette }) {
  const setCursor = (node: Konva.Node, cursor: string) => {
    const container = node.getStage()?.container();
    if (container) container.style.cursor = cursor;
  };
  return (
    <Group
      // Hidden at low detail, where it would dwarf its frame.
      name={`frame-handle ${LOD.full}`}
      ref={applyDetail}
      onMouseEnter={(event) => setCursor(event.target, 'grab')}
      onMouseLeave={(event) => setCursor(event.target, '')}
      onPointerDown={(event) => {
        if (event.evt.button !== 0) return;
        const node = event.target;
        setCursor(node, 'grabbing');
        // On the window: the release may come from anywhere.
        window.addEventListener('pointerup', () => setCursor(node, 'grab'), { once: true });
      }}
    >
      <Rect
        x={-GRIP - GRIP_GAP}
        width={GRIP}
        height={GRIP}
        fill={palette.gripFill}
        stroke={palette.gripBorder}
        strokeWidth={1}
        cornerRadius={6}
      />
      {[0, 1, 2, 3, 4, 5].map((dot) => (
        <Circle
          key={dot}
          x={-GRIP - GRIP_GAP + 9 + (dot % 2) * 6}
          y={6 + Math.floor(dot / 2) * 6}
          radius={1.75}
          fill={palette.gripDot}
          listening={false}
        />
      ))}
    </Group>
  );
}

export interface PointerHandlers {
  onPointerDown: (event: Konva.KonvaEventObject<PointerEvent>, object: BoardObject) => void;
  onDoubleClick: (object: BoardObject) => void;
  onDragStart: (event: Konva.KonvaEventObject<DragEvent>, object: BoardObject) => void;
  onDragMove: (event: Konva.KonvaEventObject<DragEvent>, object: BoardObject) => void;
  onDragEnd: (event: Konva.KonvaEventObject<DragEvent>, object: BoardObject) => void;
}

interface NodeProps extends PointerHandlers {
  object: BoardObject;
  selected: boolean;
  /** Draggable and editable: false for viewers and for the connect and create tools. */
  draggable: boolean;
  register: Register;
  /** The text editor is open over this object, so its own text is not painted. */
  editing: boolean;
  palette: Palette;
  /** Frames only: whether the grip is shown. */
  showHandle: boolean;
}

function sceneShape(draw: (ctx: Context, shape: ShapeNode) => void) {
  return draw;
}

/** The lines of a rounded diamond, a cylinder, a cloud and so on, in local coordinates. */
const shapeDrawers = {
  diamond: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w / 2, h);
      ctx.lineTo(0, h / 2);
      ctx.closePath();
      ctx.fillStrokeShape(shape);
    }),

  parallelogram: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      ctx.beginPath();
      ctx.moveTo(w * 0.2, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w * 0.8, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fillStrokeShape(shape);
    }),

  cylinder: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      const ry = Math.min(h * 0.12, w / 2);
      ctx.beginPath();
      ctx.moveTo(0, ry);
      ctx.lineTo(0, h - ry);
      ctx.ellipse(w / 2, h - ry, w / 2, ry, 0, Math.PI, 0, true);
      ctx.lineTo(w, ry);
      // Only the back of the lid, which ends where the outline began.
      ctx.ellipse(w / 2, ry, w / 2, ry, 0, 0, Math.PI, true);
      ctx.closePath();
      ctx.fillStrokeShape(shape);
      // The front rim of the top face.
      ctx.beginPath();
      ctx.ellipse(w / 2, ry, w / 2, ry, 0, 0, Math.PI, false);
      ctx.strokeShape(shape);
    }),

  cloud: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      const bumps: [number, number, number][] = [
        [0.3, 0.6, 0.28],
        [0.55, 0.42, 0.32],
        [0.78, 0.6, 0.24],
        [0.52, 0.74, 0.26],
      ];
      const trace = ([cx, cy, r]: [number, number, number]) => {
        ctx.moveTo(w * (cx + r), h * cy);
        ctx.ellipse(w * cx, h * cy, w * r, h * r * 0.9, 0, 0, 2 * Math.PI, false);
      };
      // One fill for all, or a see-through colour would darken where the bumps overlap.
      ctx.beginPath();
      bumps.forEach(trace);
      ctx.fillShape(shape);
      bumps.forEach((bump) => {
        ctx.save();
        // Each line is hidden inside the other bumps, so that none crosses the label.
        for (const other of bumps) {
          if (other === bump) continue;
          ctx.beginPath();
          ctx.rect(-w - 2, -h - 2, 3 * w + 4, 3 * h + 4);
          trace(other);
          ctx.clip('evenodd');
        }
        ctx.beginPath();
        trace(bump);
        ctx.strokeShape(shape);
        ctx.restore();
      });
    }),

  server: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.fillStrokeShape(shape);
      ctx.beginPath();
      ctx.moveTo(0, h / 3);
      ctx.lineTo(w, h / 3);
      ctx.moveTo(0, (2 * h) / 3);
      ctx.lineTo(w, (2 * h) / 3);
      ctx.strokeShape(shape);
    }),

  actor: (w: number, h: number) =>
    sceneShape((ctx, shape) => {
      const head = Math.min(w, h) * 0.18;
      ctx.beginPath();
      ctx.ellipse(w / 2, head, head, head, 0, 0, 2 * Math.PI, false);
      ctx.fillStrokeShape(shape);
      ctx.beginPath();
      ctx.moveTo(w / 2, 2 * head);
      ctx.lineTo(w / 2, h * 0.7);
      ctx.moveTo(w * 0.15, h * 0.38);
      ctx.lineTo(w * 0.85, h * 0.38);
      ctx.moveTo(w / 2, h * 0.7);
      ctx.lineTo(w * 0.22, h);
      ctx.moveTo(w / 2, h * 0.7);
      ctx.lineTo(w * 0.78, h);
      ctx.strokeShape(shape);
    }),
};

function Label({
  text,
  layout,
  editing,
  listening = false,
  hitTextOnly = false,
}: {
  text: string;
  layout: TextLayout;
  editing: boolean;
  listening?: boolean;
  /** Only the words catch the pointer, not the whole box. */
  hitTextOnly?: boolean;
}) {
  return (
    <Text
      {...CHEAP}
      name={LOD.full}
      ref={applyDetail}
      x={layout.x}
      y={layout.y}
      width={layout.w}
      height={layout.h}
      padding={layout.padding}
      align={layout.align}
      verticalAlign={layout.vertical}
      text={text}
      fontSize={layout.fontSize}
      fontStyle={layout.bold ? 'bold' : 'normal'}
      fontFamily={TEXT_FONT}
      lineHeight={LINE_HEIGHT}
      fill={layout.color}
      wrap={layout.singleLine ? 'none' : 'word'}
      ellipsis={layout.ellipsis}
      // Not `visible`, which would shrink the selection border around a text object.
      opacity={editing ? 0 : 1}
      listening={listening}
      hitFunc={
        hitTextOnly
          ? (ctx, shape) => {
              const node = shape as Konva.Text;
              const width = Math.min(node.width(), Math.max(40, node.getTextWidth()));
              ctx.beginPath();
              ctx.rect(0, 0, width, node.height());
              ctx.closePath();
              ctx.fillStrokeShape(shape);
            }
          : undefined
      }
    />
  );
}

function StickyNode({
  object,
  fill,
  stroke,
}: {
  object: BoardObject;
  fill: string;
  stroke: string | null;
}) {
  const { w, h } = object;
  return (
    <>
      <Rect
        {...CHEAP}
        width={w}
        height={h}
        name={LOD.shadow}
        ref={applyDetail}
        fill={fill}
        stroke={stroke ?? undefined}
        strokeWidth={stroke ? 2 : 0}
        cornerRadius={4}
        shadowColor="black"
        shadowBlur={8}
        shadowOpacity={0.2}
        shadowOffsetY={3}
      />
      <Shape
        {...CHEAP}
        width={w}
        height={h}
        fill="rgba(0, 0, 0, 0.08)"
        listening={false}
        sceneFunc={(ctx, shape) => {
          ctx.beginPath();
          ctx.moveTo(w, h - 22);
          ctx.lineTo(w, h);
          ctx.lineTo(w - 22, h);
          ctx.closePath();
          ctx.fillStrokeShape(shape);
        }}
      />
    </>
  );
}

function ObjectBody({
  object,
  editing,
  palette,
}: {
  object: BoardObject;
  editing: boolean;
  palette: Palette;
}) {
  const { w, h, variant, text } = object;
  const layout = textLayout(object, palette);
  const words = layout && <Label text={text} layout={layout} editing={editing} />;
  const fill = object.fill ?? palette.shapeFill;
  const stroke = object.stroke ?? palette.stroke;

  switch (object.type) {
    case 'sticky':
      return (
        <>
          <StickyNode object={object} fill={stickyFill(object)} stroke={object.stroke} />
          {words}
        </>
      );

    case 'rect': {
      if (
        variant === 'diamond' ||
        variant === 'parallelogram' ||
        variant === 'cylinder' ||
        variant === 'cloud' ||
        variant === 'server'
      ) {
        const draw = shapeDrawers[variant](w, h);
        return (
          <>
            <Shape
              {...CHEAP}
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={2}
              sceneFunc={draw}
            />
            {words}
          </>
        );
      }
      return (
        <>
          <Rect
            {...CHEAP}
            width={w}
            height={h}
            fill={fill}
            stroke={stroke}
            strokeWidth={2}
            cornerRadius={variant === 'rounded' ? 18 : 2}
          />
          {words}
        </>
      );
    }

    case 'ellipse': {
      if (variant === 'actor') {
        return (
          <>
            <Shape
              {...CHEAP}
              name="bounds"
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={2}
              sceneFunc={shapeDrawers.actor(w, h)}
            />
            {/* An empty label would still widen the selection border. */}
            {text && words}
          </>
        );
      }
      const radiusX = variant === 'circle' ? Math.min(w, h) / 2 : w / 2;
      const radiusY = variant === 'circle' ? Math.min(w, h) / 2 : h / 2;
      return (
        <>
          <Ellipse
            {...CHEAP}
            x={w / 2}
            y={h / 2}
            radiusX={radiusX}
            radiusY={radiusY}
            fill={fill}
            stroke={stroke}
            strokeWidth={2}
          />
          {words}
        </>
      );
    }

    case 'text':
      // The words are all there is to a text object, so they catch the pointer. Zoomed far out,
      // a faint block stands in for them.
      return (
        <>
          <Label text={text} layout={layout!} editing={editing} listening />
          <Rect
            {...CHEAP}
            name={LOD.low}
            ref={applyDetail}
            width={w}
            height={h}
            fill={layout!.color}
            opacity={0.25}
          />
        </>
      );

    case 'frame':
      return (
        <>
          <Rect
            {...CHEAP}
            name="bounds"
            width={w}
            height={h}
            stroke={palette.frameBorder}
            strokeWidth={2}
            dash={[10, 6]}
            fillEnabled={false}
            // Only the border catches the pointer, so the inside stays free for marquee selection.
            hitStrokeWidth={12}
          />
          <Label text={text} layout={layout!} editing={editing} listening hitTextOnly />
        </>
      );

    case 'draw': {
      const points = (object.points ?? []).map((value, i) => value * (i % 2 ? h : w));
      return (
        <Line
          {...CHEAP}
          points={asLine(points)}
          {...penStyle(variant, penColor(object.stroke, palette))}
        />
      );
    }

    case 'connector':
      return null;
  }
}

/** A board object (not a connector), drawn at its own position with its own rotation. */
export const ObjectNode = memo(function ObjectNode({
  object,
  selected,
  draggable,
  register,
  editing,
  palette,
  showHandle,
  onPointerDown,
  onDoubleClick,
  onDragStart,
  onDragMove,
  onDragEnd,
}: NodeProps) {
  const exactBounds =
    object.type === 'frame' || (object.type === 'ellipse' && object.variant === 'actor');
  return (
    <Group
      id={object.id}
      ref={(node) => {
        if (node) {
          // Konva's transformer measures a node by calling this on it.
          if (exactBounds) node.getClientRect = boundsRect;
          else Reflect.deleteProperty(node, 'getClientRect');
          scaleHandle(node);
        }
        register(object.id, node);
      }}
      onTransform={(event) => scaleHandle(event.currentTarget)}
      x={object.x}
      y={object.y}
      rotation={object.rotation}
      draggable={draggable}
      onPointerDown={(event) => onPointerDown(event, object)}
      onDblClick={() => onDoubleClick(object)}
      onDragStart={(event) => onDragStart(event, object)}
      onDragMove={(event) => onDragMove(event, object)}
      onDragEnd={(event) => onDragEnd(event, object)}
      name={selected ? 'selected' : undefined}
    >
      <ObjectBody object={object} editing={editing} palette={palette} />
      {object.type === 'frame' && showHandle && <FrameHandle palette={palette} />}
    </Group>
  );
});

interface ConnectorNodeProps {
  object: BoardObject;
  points: number[];
  selected: boolean;
  register: Register;
  editing: boolean;
  palette: Palette;
  onPointerDown: (event: Konva.KonvaEventObject<PointerEvent>, object: BoardObject) => void;
  onDoubleClick: (object: BoardObject) => void;
}

/** A connector, drawn between its two anchors. Its geometry is never stored, only derived. */
export const ConnectorNode = memo(function ConnectorNode({
  object,
  points,
  selected,
  register,
  editing,
  palette,
  onPointerDown,
  onDoubleClick,
}: ConnectorNodeProps) {
  const color = selected ? palette.accent : palette.stroke;
  return (
    <>
      <Arrow
        {...CHEAP}
        id={object.id}
        ref={(node) => register(object.id, node)}
        points={points}
        stroke={color}
        fill={color}
        strokeWidth={2}
        pointerLength={10}
        pointerWidth={9}
        hitStrokeWidth={14}
        onPointerDown={(event) => onPointerDown(event, object)}
        onDblClick={() => onDoubleClick(object)}
      />
      {object.text && (
        <Label text={object.text} layout={textLayout(object, palette, points)!} editing={editing} />
      )}
    </>
  );
});

/** Adds an outline in the given colour, for presence: other people's selections. */
export function OutlineRect({
  x,
  y,
  w,
  h,
  color,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}) {
  return (
    <Rect
      x={x - 3}
      y={y - 3}
      width={w + 6}
      height={h + 6}
      stroke={color}
      strokeWidth={2}
      dash={[6, 4]}
      listening={false}
    />
  );
}
