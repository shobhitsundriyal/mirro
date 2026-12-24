import { boundsOf, type BoardObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { object } from './fixtures';
import { layoutGroups } from './layout';

const notes = Array.from({ length: 9 }, (_, i) => object(`n${i}`, { x: 500 + i, y: 300 + i }));
const groups = [
  { title: 'One', notes: notes.slice(0, 5) },
  { title: 'Two', notes: notes.slice(5, 7) },
  { title: 'Three', notes: notes.slice(7) },
];

/** The boxes of the frames, and of the notes where the edit puts them. */
function placed(edit: ReturnType<typeof layoutGroups>, all: BoardObject[]) {
  const frames = new Map(
    edit.create.map(({ id, object: frame }) => [
      id,
      { left: frame.x, top: frame.y, right: frame.x + frame.w, bottom: frame.y + frame.h },
    ]),
  );
  const moved = edit.move.map(({ id, x, y, parentId }) => ({
    frame: frames.get(parentId!)!,
    box: boundsOf({ ...all.find((note) => note.id === id)!, x, y })!,
  }));
  return { frames: [...frames.values()], moved };
}

type Box = NonNullable<ReturnType<typeof boundsOf>>;
const overlap = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function expectTidy(boxes: Box[]) {
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(overlap(a, b)).toBe(false)));
}

describe('layoutGroups', () => {
  it('puts every note inside its frame, with nothing overlapping', () => {
    const edit = layoutGroups(groups, notes);
    const { frames, moved } = placed(edit, notes);
    expect(edit.create.map((frame) => frame.object.text)).toEqual(['One', 'Two', 'Three']);
    expect(moved).toHaveLength(9);
    expectTidy(frames);
    expectTidy(moved.map((note) => note.box));
    for (const { frame, box } of moved) {
      expect(box.left).toBeGreaterThanOrEqual(frame.left + 24);
      expect(box.top).toBeGreaterThanOrEqual(frame.top + 24);
      expect(box.right).toBeLessThanOrEqual(frame.right - 24);
      expect(box.bottom).toBeLessThanOrEqual(frame.bottom - 24);
    }
    // Two frames a row: the third is below the first.
    expect(frames[2]!.left).toBe(frames[0]!.left);
    expect(frames[2]!.top).toBe(frames[0]!.bottom + 80);
  });

  it('starts where the notes were when that space is clear', () => {
    const far = object('far', { x: 5000, y: 300 });
    const line = object('line', { type: 'connector', x: 500, y: 300 });
    const { frames } = placed(layoutGroups(groups, [...notes, far, line]), notes);
    expect(frames[0]).toMatchObject({ left: 500, top: 300 });
  });

  it('goes right of everything when something is in the way', () => {
    const inTheWay = object('rect', { type: 'rect', x: 700, y: 400 });
    const far = object('far', { x: 3000, y: -900 });
    const { frames } = placed(layoutGroups(groups, [...notes, inTheWay, far]), notes);
    expect(frames[0]).toMatchObject({ left: 3100 + 120, top: 300 });
  });

  it('makes room for a rotated note', () => {
    const turned = [object('a', { rotation: 45 }), object('b', { rotation: 90, x: 400.4 })];
    const edit = layoutGroups([{ title: 'Turned', notes: turned }], turned);
    const { frames, moved } = placed(edit, turned);
    expectTidy(moved.map((note) => note.box));
    for (const { box } of moved) {
      // Coordinates are rounded, so allow a pixel.
      expect(box.left).toBeGreaterThanOrEqual(frames[0]!.left + 23);
      expect(box.right).toBeLessThanOrEqual(frames[0]!.right - 23);
    }
    for (const { x, y } of edit.move) expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true);
  });
});
