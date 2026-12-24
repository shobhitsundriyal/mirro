// Pure geometry of what is on screen: object bounds, culling and zoom-to-fit.
// No Konva, no React.
import type { BoardObject } from '@mirro/shared';

import { connectorPoints, intersects, pointsBox, type Box, type Point } from './geometry';

/** The stage's position and zoom. A board point p is on screen at p * scale + (x, y). */
export interface View {
  x: number;
  y: number;
  scale: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Board units between the background dots at 100%. */
const DOT_SPACING = 24;

/**
 * The background dots, in screen pixels: how far apart they are, and where in [0, gap) the one on
 * board point (0, 0) falls. Zoomed, the board spacing doubles or halves, so that the gap stays in
 * [16, 32) and the dots neither crowd together nor drift off the screen.
 */
export function dotGrid(view: View): { gap: number; x: number; y: number } {
  let gap = DOT_SPACING * view.scale;
  while (gap < 16) gap *= 2;
  while (gap >= 32) gap /= 2;
  const wrap = (offset: number) => ((offset % gap) + gap) % gap;
  return { gap, x: wrap(view.x), y: wrap(view.y) };
}

/** Room for what is drawn outside an object's box: stroke, shadow and a frame's title. */
const OBJECT_PAD = 30;
/** An actor's label is up to 140 wide, under a figure that may be very narrow. */
const ACTOR_PAD = 72;
/** Half of a connector's label, which also covers its stroke and arrowhead. */
const CONNECTOR_PAD = 72;

const grow = (box: Box, x: number, y = x): Box => ({
  x: box.x - x,
  y: box.y - y,
  w: box.w + 2 * x,
  h: box.h + 2 * y,
});

/** The upright box around an object, which turns about its top-left corner. */
export function rotatedBox({
  x,
  y,
  w,
  h,
  rotation,
}: Pick<BoardObject, 'x' | 'y' | 'w' | 'h' | 'rotation'>): Box {
  if (!rotation) return { x, y, w, h };
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return offset(
    pointsBox([0, 0, w * cos, w * sin, -h * sin, h * cos, w * cos - h * sin, w * sin + h * cos]),
    x,
    y,
  );
}

const offset = (box: Box, x: number, y: number): Box => ({ ...box, x: box.x + x, y: box.y + y });

/** Everything an object paints lies inside this. `path` is a connector's points. */
export function paintedBounds(object: BoardObject, path?: number[]): Box | null {
  if (object.type === 'connector') return path ? grow(pointsBox(path), CONNECTOR_PAD) : null;
  const actor = object.type === 'ellipse' && object.variant === 'actor';
  return grow(rotatedBox(object), actor ? ACTOR_PAD : OBJECT_PAD, OBJECT_PAD);
}

/**
 * The objects to mount: those meeting `area`, and those in `keep` wherever they are. Frames come
 * first, as they lie beneath everything; the rest stay in z order.
 */
export function visibleObjects(
  objects: readonly BoardObject[],
  paths: ReadonlyMap<string, number[]>,
  area: Box,
  keep: ReadonlySet<string>,
): BoardObject[] {
  const frames: BoardObject[] = [];
  const rest: BoardObject[] = [];
  for (const object of objects) {
    const box = paintedBounds(object, paths.get(object.id));
    // No box: a connector with a missing end, which is not drawn.
    if (!box || (!keep.has(object.id) && !intersects(box, area))) continue;
    (object.type === 'frame' ? frames : rest).push(object);
  }
  return frames.concat(rest);
}

const contains = (outer: Box, inner: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

/** The box around everything that is painted, or null for an empty board. */
export function paintedContentBounds(
  objects: readonly BoardObject[],
  paths: ReadonlyMap<string, number[]>,
): Box | null {
  const corners: number[] = [];
  for (const object of objects) {
    const box = paintedBounds(object, paths.get(object.id));
    if (box) corners.push(box.x, box.y, box.x + box.w, box.y + box.h);
  }
  return corners.length ? pointsBox(corners) : null;
}

/** Hands back the previous array while its items are the same, so that nothing re-renders. */
export function createListCache<T>() {
  let last: T[] = [];
  return (next: T[]): T[] => {
    if (next.length !== last.length || next.some((item, i) => item !== last[i])) last = next;
    return last;
  };
}

/** The part of the board on screen. */
export function visibleArea(view: View, size: Size): Box {
  return {
    x: -view.x / view.scale,
    y: -view.y / view.scale,
    w: size.width / view.scale,
    h: size.height / view.scale,
  };
}

/** The board point in the middle of the screen. */
export function viewCentre(view: View, size: Size): Point {
  const { x, y, w, h } = visibleArea(view, size);
  return { x: x + w / 2, y: y + h / 2 };
}

/**
 * The area to cull against, with half a screen of margin all round. The last one is returned
 * unchanged while the screen stays inside it, so that most pan steps cost nothing. It is kept
 * too, wherever the screen goes, while it holds all of `content` (the painted bounds), as there
 * is then nothing more to mount. It is redone after zooming far in, or everything from the wider
 * view would stay mounted.
 */
export function cullArea(
  last: Box | null,
  view: View,
  size: Size,
  content: Box | null = null,
): Box {
  const seen = visibleArea(view, size);
  if (
    last &&
    last.w <= seen.w * 3 &&
    (contains(last, seen) || (content !== null && contains(last, content)))
  ) {
    return last;
  }
  return grow(seen, seen.w / 2, seen.h / 2);
}

/** The box around every object and connector, or null for an empty board. */
export function contentBounds(
  objects: readonly BoardObject[],
  paths: ReadonlyMap<string, number[]>,
): Box | null {
  const corners: number[] = [];
  for (const object of objects) {
    const path = paths.get(object.id);
    if (object.type === 'connector' && !path) continue;
    const box = object.type === 'connector' ? pointsBox(path!) : rotatedBox(object);
    corners.push(box.x, box.y, box.x + box.w, box.y + box.h);
  }
  return corners.length ? pointsBox(corners) : null;
}

/** The view that centres `content` on screen, as large as the zoom limits and padding allow. */
export function fitView(
  content: Box,
  size: Size,
  { min, max, padding }: { min: number; max: number; padding: number },
): View {
  const scale = Math.min(
    max,
    Math.max(
      min,
      Math.min(
        Math.max(1, size.width - 2 * padding) / Math.max(1, content.w),
        Math.max(1, size.height - 2 * padding) / Math.max(1, content.h),
      ),
    ),
  );
  return {
    x: size.width / 2 - (content.x + content.w / 2) * scale,
    y: size.height / 2 - (content.y + content.h / 2) * scale,
    scale,
  };
}

/** The view at a new zoom that keeps the board point under `at` (screen pixels) where it is. */
export function zoomAbout(view: View, at: Point, scale: number): View {
  return {
    x: at.x - ((at.x - view.x) / view.scale) * scale,
    y: at.y - ((at.y - view.y) / view.scale) * scale,
    scale,
  };
}

const samePath = (a: number[] | undefined, b: number[]) =>
  a?.length === b.length && a.every((value, i) => value === b[i]);

/**
 * Connector paths by id, derived from their shapes and never stored. A path that did not change
 * is the same array as last time, so its canvas node does not re-render.
 */
export function createPathCache() {
  let last = new Map<string, number[]>();
  return (
    objects: readonly BoardObject[],
    boxOfId: (id: string) => Box | undefined,
  ): Map<string, number[]> => {
    const next = new Map<string, number[]>();
    for (const object of objects) {
      if (object.type !== 'connector') continue;
      const points = connectorPoints(object, boxOfId);
      if (!points) continue;
      const before = last.get(object.id);
      next.set(object.id, samePath(before, points) ? before! : points);
    }
    last = next;
    return next;
  };
}
