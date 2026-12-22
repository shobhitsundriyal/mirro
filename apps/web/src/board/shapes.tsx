// Our own shape components. Every board object type and variant is drawn here, on Konva
// primitives. Variants that Konva has no primitive for are drawn with a custom scene function.
import type { BoardObject } from '@mirro/shared';
import type Konva from 'konva';
import { Arrow, Ellipse, Group, Rect, Shape, Text } from 'react-konva';

import { fitFontSize, type Point } from './geometry';

export const STICKY_COLORS: Record<string, string> = {
  default: '#fde68a',
  pink: '#fbcfe8',
  orange: '#fed7aa',
  green: '#bbf7d0',
  blue: '#bfdbfe',
  purple: '#ddd6fe',
};

const INK = '#1f2937';
const STROKE = '#334155';
const SELECTED = '#2563eb';

type Context = Konva.Context;
type ShapeNode = Konva.Shape;

export type Register = (id: string, node: Konva.Node | null) => void;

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
      ctx.ellipse(w / 2, ry, w / 2, ry, 0, 2 * Math.PI, 0, false);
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
      for (const [cx, cy, r] of bumps) {
        ctx.beginPath();
        ctx.ellipse(w * cx, h * cy, w * r, h * r * 0.9, 0, 0, 2 * Math.PI, false);
        ctx.fillStrokeShape(shape);
      }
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

function labelFor(object: BoardObject) {
  return object.text;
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
        width={w}
        height={h}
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
      <Text
        width={w}
        height={h}
        padding={12}
        text={labelFor(object)}
        fontSize={fitFontSize(object.text, w, h)}
        fontFamily="system-ui, sans-serif"
        fill={INK}
        wrap="word"
        listening={false}
      />
    </>
  );
}

function ObjectBody({ object }: { object: BoardObject }) {
  const { w, h, variant, text } = object;
  const fill = object.fill ?? '#ffffff';
  const stroke = object.stroke ?? STROKE;

  switch (object.type) {
    case 'sticky':
      return (
        <StickyNode
          object={object}
          fill={object.fill ?? STICKY_COLORS[variant] ?? STICKY_COLORS.default!}
          stroke={object.stroke}
        />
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
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={2}
              sceneFunc={draw}
            />
            <Text
              width={w}
              height={h}
              text={text}
              align="center"
              verticalAlign="middle"
              padding={10}
              fontSize={fitFontSize(text, w, h, 20, 10)}
              fontFamily="system-ui, sans-serif"
              fill={INK}
              wrap="word"
              listening={false}
            />
          </>
        );
      }
      return (
        <>
          <Rect
            width={w}
            height={h}
            fill={fill}
            stroke={stroke}
            strokeWidth={2}
            cornerRadius={variant === 'rounded' ? 18 : 2}
          />
          <Text
            width={w}
            height={h}
            text={text}
            align="center"
            verticalAlign="middle"
            padding={10}
            fontSize={fitFontSize(text, w, h, 20, 10)}
            fontFamily="system-ui, sans-serif"
            fill={INK}
            wrap="word"
            listening={false}
          />
        </>
      );
    }

    case 'ellipse': {
      if (variant === 'actor') {
        return (
          <Shape
            width={w}
            height={h}
            fill={fill}
            stroke={stroke}
            strokeWidth={2}
            sceneFunc={shapeDrawers.actor(w, h)}
          />
        );
      }
      const radiusX = variant === 'circle' ? Math.min(w, h) / 2 : w / 2;
      const radiusY = variant === 'circle' ? Math.min(w, h) / 2 : h / 2;
      return (
        <>
          <Ellipse
            x={w / 2}
            y={h / 2}
            radiusX={radiusX}
            radiusY={radiusY}
            fill={fill}
            stroke={stroke}
            strokeWidth={2}
          />
          <Text
            width={w}
            height={h}
            text={text}
            align="center"
            verticalAlign="middle"
            padding={12}
            fontSize={fitFontSize(text, w, h, 20, 10)}
            fontFamily="system-ui, sans-serif"
            fill={INK}
            wrap="word"
            listening={false}
          />
        </>
      );
    }

    case 'text': {
      const size = variant === 'heading' ? 36 : variant === 'body' ? 16 : 22;
      return (
        <Text
          width={w}
          height={h}
          text={text}
          fontSize={size}
          fontStyle={variant === 'heading' ? 'bold' : 'normal'}
          fontFamily="system-ui, sans-serif"
          fill={object.fill ?? INK}
          wrap="word"
        />
      );
    }

    case 'frame':
      return (
        <>
          <Rect
            width={w}
            height={h}
            stroke="#94a3b8"
            strokeWidth={2}
            dash={[10, 6]}
            fillEnabled={false}
            // Only the border catches the pointer, so the inside stays free for marquee selection.
            hitStrokeWidth={12}
          />
          <Text
            x={0}
            y={-24}
            width={w}
            text={text}
            fontSize={16}
            fontStyle="bold"
            fontFamily="system-ui, sans-serif"
            fill="#475569"
            listening={false}
          />
        </>
      );

    case 'connector':
      return null;
  }
}

/** A board object (not a connector), drawn at its own position with its own rotation. */
export function ObjectNode({
  object,
  selected,
  draggable,
  register,
  onPointerDown,
  onDoubleClick,
  onDragStart,
  onDragMove,
  onDragEnd,
}: NodeProps) {
  return (
    <Group
      id={object.id}
      ref={(node) => register(object.id, node)}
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
      <ObjectBody object={object} />
    </Group>
  );
}

interface ConnectorNodeProps {
  object: BoardObject;
  points: number[];
  selected: boolean;
  register: Register;
  onPointerDown: (event: Konva.KonvaEventObject<PointerEvent>, object: BoardObject) => void;
  onDoubleClick: (object: BoardObject) => void;
}

/** A connector, drawn between its two anchors. Its geometry is never stored, only derived. */
export function ConnectorNode({
  object,
  points,
  selected,
  register,
  onPointerDown,
  onDoubleClick,
}: ConnectorNodeProps) {
  const color = selected ? SELECTED : STROKE;
  const midpoint: Point = {
    x: ((points[0] ?? 0) + (points[points.length - 2] ?? 0)) / 2,
    y: ((points[1] ?? 0) + (points[points.length - 1] ?? 0)) / 2,
  };
  return (
    <>
      <Arrow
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
        <Text
          x={midpoint.x - 70}
          y={midpoint.y - 9}
          width={140}
          align="center"
          text={object.text}
          fontSize={14}
          fill={INK}
          listening={false}
        />
      )}
    </>
  );
}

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

export { SELECTED };
