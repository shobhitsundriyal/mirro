// Pure geometry for the canvas: anchors, connector paths, hit boxes. No Konva, no React.
import type { Anchor, BoardObject } from '@mirro/shared';

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const ANCHORS: readonly Anchor[] = ['top', 'right', 'bottom', 'left'];

export function anchorPoint(box: Box, anchor: Anchor): Point {
  switch (anchor) {
    case 'top':
      return { x: box.x + box.w / 2, y: box.y };
    case 'right':
      return { x: box.x + box.w, y: box.y + box.h / 2 };
    case 'bottom':
      return { x: box.x + box.w / 2, y: box.y + box.h };
    case 'left':
      return { x: box.x, y: box.y + box.h / 2 };
    case 'center':
      return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  }
}

/** The edge midpoint nearest to a point. Used when the user clicks a shape to connect it. */
export function nearestAnchor(box: Box, point: Point): Anchor {
  let best: Anchor = 'top';
  let bestDistance = Infinity;
  for (const anchor of ANCHORS) {
    const p = anchorPoint(box, anchor);
    const distance = (p.x - point.x) ** 2 + (p.y - point.y) ** 2;
    if (distance < bestDistance) {
      best = anchor;
      bestDistance = distance;
    }
  }
  return best;
}

export function boxOf(object: Pick<BoardObject, 'x' | 'y' | 'w' | 'h'>): Box {
  return { x: object.x, y: object.y, w: object.w, h: object.h };
}

export function intersects(a: Box, b: Box): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

export function containsPoint(box: Box, point: Point): boolean {
  return (
    point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h
  );
}

export function normalizeRect(x1: number, y1: number, x2: number, y2: number): Box {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

/**
 * The box dragged from one point to another, in any direction. `square` gives it equal sides, the
 * longer one's. A side shorter than `least` grows the way the drag went.
 */
export function dragBox(from: Point, to: Point, square: boolean, least: number): Box {
  let w = Math.abs(to.x - from.x);
  let h = Math.abs(to.y - from.y);
  if (square) w = h = Math.max(w, h);
  w = Math.max(w, least);
  h = Math.max(h, least);
  return { x: to.x < from.x ? from.x - w : from.x, y: to.y < from.y ? from.y - h : from.y, w, h };
}

export interface ConnectorLike {
  variant: string;
  from: { objectId: string; anchor: Anchor } | null;
  to: { objectId: string; anchor: Anchor } | null;
}

/**
 * The flat point list Konva's Arrow takes, or null when either end is missing.
 * A connector to a deleted shape is hidden, and the next local edit removes it.
 */
export function connectorPoints(
  connector: ConnectorLike,
  resolve: (objectId: string) => Box | undefined,
): number[] | null {
  if (!connector.from || !connector.to) return null;
  const fromBox = resolve(connector.from.objectId);
  const toBox = resolve(connector.to.objectId);
  if (!fromBox || !toBox) return null;

  const a = anchorPoint(fromBox, connector.from.anchor);
  const b = anchorPoint(toBox, connector.to.anchor);

  if (connector.variant !== 'elbow') return [a.x, a.y, b.x, b.y];

  const horizontal = (anchor: Anchor) => anchor === 'left' || anchor === 'right';
  if (horizontal(connector.from.anchor) || horizontal(connector.to.anchor)) {
    const midX = (a.x + b.x) / 2;
    return [a.x, a.y, midX, a.y, midX, b.y, b.x, b.y];
  }
  const midY = (a.y + b.y) / 2;
  return [a.x, a.y, a.x, midY, b.x, midY, b.x, b.y];
}

/** Box of a connector's drawn path, used for marquee selection. */
export function pointsBox(points: number[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i] ?? 0;
    const y = points[i + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * The largest font size, down to `min`, at which the text fits the box. Estimates character
 * width at 0.55em, which is close enough for a sans-serif face.
 */
export function fitFontSize(
  text: string,
  width: number,
  height: number,
  max = 28,
  min = 10,
): number {
  const innerWidth = Math.max(width - 24, 1);
  const innerHeight = Math.max(height - 24, 1);
  for (let size = max; size > min; size -= 1) {
    const charsPerLine = Math.max(1, Math.floor(innerWidth / (size * 0.55)));
    const lines = text
      .split('\n')
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
    if (lines * size * 1.25 <= innerHeight) return size;
  }
  return min;
}

/** The centre of an object, which turns about its top-left corner. */
export function centreOf({
  x,
  y,
  w,
  h,
  rotation,
}: Pick<BoardObject, 'x' | 'y' | 'w' | 'h' | 'rotation'>): Point {
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return { x: x + (w * cos - h * sin) / 2, y: y + (w * sin + h * cos) / 2 };
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/**
 * Ramer-Douglas-Peucker on a flat x,y list: drops points that lie within `epsilon` of the line
 * through their neighbours. A stack, not recursion, since a stroke can be very long.
 */
export function simplifyStroke(points: readonly number[], epsilon: number): number[] {
  const count = points.length / 2;
  if (count <= 2) return [...points];
  const at = (i: number) => ({ x: points[i * 2]!, y: points[i * 2 + 1]! });
  const keep = new Set([0, count - 1]);
  const spans: [number, number][] = [[0, count - 1]];
  while (spans.length > 0) {
    const [first, last] = spans.pop()!;
    let worst = 0;
    let index = 0;
    for (let i = first + 1; i < last; i++) {
      const distance = distanceToSegment(at(i), at(first), at(last));
      if (distance > worst) {
        worst = distance;
        index = i;
      }
    }
    if (worst > epsilon) {
      keep.add(index);
      spans.push([first, index], [index, last]);
    }
  }
  return [...keep].sort((a, b) => a - b).flatMap((i) => [points[i * 2]!, points[i * 2 + 1]!]);
}

/** A stroke in world coordinates as a box plus points relative to it, each 0..1. */
export function normalizeStroke(points: readonly number[]): Box & { points: number[] } {
  const { x: minX, y: minY, w: width, h: height } = pointsBox([...points]);
  const w = Math.max(width, 1);
  const h = Math.max(height, 1);
  // A dot or a straight line sits in the middle of its padded box.
  const x = minX - (w - width) / 2;
  const y = minY - (h - height) / 2;
  const ratio = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1e4) / 1e4;
  return { x, y, w, h, points: points.map((v, i) => ratio(i % 2 ? (v - y) / h : (v - x) / w)) };
}
