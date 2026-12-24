// Where new things can go without covering what is already on the board.
import { boundsOf } from './board';
import type { BoardObject } from './objects';

const CLEAR_MARGIN = 40;
const ASIDE_GAP = 120;

export type Bounds = NonNullable<ReturnType<typeof boundsOf>>;

export const unionBounds = (boxes: Bounds[]): Bounds => ({
  left: Math.min(...boxes.map((box) => box.left)),
  right: Math.max(...boxes.map((box) => box.right)),
  top: Math.min(...boxes.map((box) => box.top)),
  bottom: Math.max(...boxes.map((box) => box.bottom)),
});

/** What the objects cover. Connectors have no area of their own. */
export const boxesOf = (objects: readonly BoardObject[]): Bounds[] =>
  objects.map(boundsOf).filter((box) => box !== null);

/**
 * The left edge for an area that wants to be at (left, top): that place if it is clear of `others`,
 * else right of all of them, at the same top.
 */
export function clearLeft(
  { left, top }: { left: number; top: number },
  { w, h }: { w: number; h: number },
  others: Bounds[],
): number {
  const covered = others.some(
    (box) =>
      box.left < left + w + CLEAR_MARGIN &&
      box.right > left - CLEAR_MARGIN &&
      box.top < top + h + CLEAR_MARGIN &&
      box.bottom > top - CLEAR_MARGIN,
  );
  return covered ? Math.ceil(unionBounds(others).right) + ASIDE_GAP : left;
}
