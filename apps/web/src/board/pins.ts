// Comment pins: which to show, and where each one is on screen. No Konva, no React.
import type { BoardObject, Comment } from '@mirro/shared';

import type { Point } from './geometry';
import type { CommentDraft, Thread } from './useComments';
import { rotatedBox, type View } from './viewport';

export const DRAFT_PIN = 'draft';
export const PIN_SIZE = 28;
/** Pins on one object sit this far apart, so that each can be seen and clicked. */
const PIN_STEP = 22;
const PINS_PER_ROW = 5;

export interface Pin {
  id: string;
  objectId: string | null;
  /** Where it was placed, used when there is no object or the object is gone. */
  x: number;
  y: number;
  label: string;
  initial: string;
  selected: boolean;
}

export const authorName = (comment: Comment): string =>
  comment.isAi ? 'Mirro AI' : (comment.author?.name ?? 'Deleted user');

/** Open threads, the selected one even if resolved, and the one being written. */
export function pinsOf(
  threads: Thread[] | null,
  selectedId: string | null,
  draft: CommentDraft | null,
): Pin[] {
  const pins: Pin[] = [];
  for (const { root, replies } of threads ?? []) {
    const selected = root.id === selectedId;
    if ((root.resolved && !selected) || root.x === null || root.y === null) continue;
    const name = authorName(root);
    const count = `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`;
    pins.push({
      id: root.id,
      objectId: root.objectId,
      x: root.x,
      y: root.y,
      label: `Comment by ${name}, ${count}${root.resolved ? ', resolved' : ''}`,
      initial: Array.from(name)[0]!.toUpperCase(),
      selected,
    });
  }
  if (draft) {
    pins.push({ ...draft, id: DRAFT_PIN, label: 'New comment', initial: '+', selected: true });
  }
  return pins;
}

/** The top-right corner of the upright box around a turned object. */
export function cornerOf(shape: Pick<BoardObject, 'x' | 'y' | 'w' | 'h' | 'rotation'>): Point {
  const box = rotatedBox(shape);
  return { x: box.x + box.w, y: box.y };
}

/** The point halfway along a flat x,y path. */
export function middleOf(points: readonly number[]): Point {
  const lengths: number[] = [];
  for (let i = 2; i < points.length; i += 2) {
    lengths.push(Math.hypot(points[i]! - points[i - 2]!, points[i + 1]! - points[i - 1]!));
  }
  let left = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (length > 0 && left <= length) {
      const [ax, ay, bx, by] = points.slice(i * 2, i * 2 + 4) as [number, number, number, number];
      return { x: ax + ((bx - ax) * left) / length, y: ay + ((by - ay) * left) / length };
    }
    left -= length;
  }
  return { x: points[0] ?? 0, y: points[1] ?? 0 };
}

/**
 * Screen positions of the pins' centres, in the order given. `anchorOf` says where an object's
 * pins go, or null if it is not there. Spacing is in screen pixels, so it holds at any zoom.
 */
export function layoutPins(
  pins: readonly Pick<Pin, 'objectId' | 'x' | 'y'>[],
  anchorOf: (objectId: string) => Point | null,
  view: View,
): Point[] {
  const taken = new Map<string, number>();
  return pins.map((pin) => {
    const anchor = pin.objectId === null ? null : anchorOf(pin.objectId);
    let place = 0;
    if (anchor) {
      place = taken.get(pin.objectId!) ?? 0;
      taken.set(pin.objectId!, place + 1);
    }
    const at = anchor ?? pin;
    return {
      x: at.x * view.scale + view.x + (place % PINS_PER_ROW) * PIN_STEP,
      y: at.y * view.scale + view.y + Math.floor(place / PINS_PER_ROW) * PIN_STEP,
    };
  });
}
