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
