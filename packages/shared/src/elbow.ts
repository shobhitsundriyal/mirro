// The path of an elbow connector. The canvas draws it, and the AI's layout checks what it crosses.
import type { Anchor } from './objects';

/** How far outside its two ends a line runs when both leave by the same side. */
export const ELBOW_DETOUR = 24;

type Point = { x: number; y: number };

/** Flat x,y pairs from `a` to `b`, which are the anchor points named by `from` and `to`. */
export function elbowPoints(a: Point, from: Anchor, b: Point, to: Anchor): number[] {
  // Turning halfway between two ends on the same side would cut through one of the shapes.
  if (from === to && from !== 'center') {
    if (from === 'left' || from === 'right') {
      const x =
        from === 'left' ? Math.min(a.x, b.x) - ELBOW_DETOUR : Math.max(a.x, b.x) + ELBOW_DETOUR;
      return [a.x, a.y, x, a.y, x, b.y, b.x, b.y];
    }
    const y =
      from === 'top' ? Math.min(a.y, b.y) - ELBOW_DETOUR : Math.max(a.y, b.y) + ELBOW_DETOUR;
    return [a.x, a.y, a.x, y, b.x, y, b.x, b.y];
  }

  const horizontal = (anchor: Anchor) => anchor === 'left' || anchor === 'right';
  if (horizontal(from) || horizontal(to)) {
    const midX = (a.x + b.x) / 2;
    return [a.x, a.y, midX, a.y, midX, b.y, b.x, b.y];
  }
  const midY = (a.y + b.y) / 2;
  return [a.x, a.y, a.x, midY, b.x, midY, b.x, b.y];
}
