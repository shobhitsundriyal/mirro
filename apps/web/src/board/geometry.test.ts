import { describe, expect, it } from 'vitest';

import { dragBox } from './geometry';

const from = { x: 100, y: 100 };

describe('dragBox', () => {
  it.each([
    ['down and right', { x: 150, y: 130 }, { x: 100, y: 100, w: 50, h: 30 }],
    ['down and left', { x: 50, y: 130 }, { x: 50, y: 100, w: 50, h: 30 }],
    ['up and right', { x: 150, y: 70 }, { x: 100, y: 70, w: 50, h: 30 }],
    ['up and left', { x: 50, y: 70 }, { x: 50, y: 70, w: 50, h: 30 }],
  ])('spans a drag %s', (_name, to, box) => {
    expect(dragBox(from, to, false, 10)).toEqual(box);
  });

  it('takes the longer side for a square, keeping the direction', () => {
    expect(dragBox(from, { x: 50, y: 130 }, true, 10)).toEqual({ x: 50, y: 100, w: 50, h: 50 });
    expect(dragBox(from, { x: 120, y: 20 }, true, 10)).toEqual({ x: 100, y: 20, w: 80, h: 80 });
  });

  it('grows a short side to the least size, the way the drag went', () => {
    expect(dragBox(from, { x: 97, y: 104 }, false, 10)).toEqual({ x: 90, y: 100, w: 10, h: 10 });
    expect(dragBox(from, { x: 160, y: 98 }, false, 10)).toEqual({ x: 100, y: 90, w: 60, h: 10 });
  });

  it('gives the least size to an axis that did not move', () => {
    expect(dragBox(from, { x: 100, y: 160 }, false, 10)).toEqual({ x: 100, y: 100, w: 10, h: 60 });
    expect(dragBox(from, { x: 40, y: 100 }, false, 10)).toEqual({ x: 40, y: 100, w: 60, h: 10 });
  });
});
