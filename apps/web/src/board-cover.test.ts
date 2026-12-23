import { describe, expect, it } from 'vitest';

import { boardCover, COVER_HEIGHT, COVER_WIDTH } from './board-cover';

const ids = Array.from(
  { length: 200 },
  (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
);

describe('boardCover', () => {
  it('gives the same cover for the same id', () => {
    expect(boardCover(ids[7]!)).toEqual(boardCover(ids[7]!));
  });

  it('gives different covers for different ids', () => {
    const covers = new Set(ids.map((id) => JSON.stringify(boardCover(id))));
    expect(covers.size).toBe(ids.length);
  });

  it('uses every background', () => {
    const backgrounds = new Set(ids.map((id) => boardCover(id).background));
    expect([...backgrounds].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('keeps everything inside the viewBox', () => {
    for (const id of ids) {
      const { shapes, links } = boardCover(id);
      for (const s of shapes) {
        expect(s.x).toBeGreaterThanOrEqual(0);
        expect(s.y).toBeGreaterThanOrEqual(0);
        expect(s.x + s.width).toBeLessThanOrEqual(COVER_WIDTH);
        expect(s.y + s.height).toBeLessThanOrEqual(COVER_HEIGHT);
      }
      for (const l of links) {
        for (const x of [l.x1, l.x2]) expect(x >= 0 && x <= COVER_WIDTH).toBe(true);
        for (const y of [l.y1, l.y2]) expect(y >= 0 && y <= COVER_HEIGHT).toBe(true);
      }
    }
  });
});
