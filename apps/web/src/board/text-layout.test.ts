import { elbowPoints, type Anchor, type BoardObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { PALETTES } from './palette';
import { textLayout } from './text-layout';

function object(type: BoardObject['type'], text: string): BoardObject {
  return {
    id: 'o1',
    type,
    variant: 'default',
    x: 0,
    y: 0,
    w: 200,
    h: 160,
    rotation: 0,
    fill: null,
    stroke: null,
    z: 'a0',
    text,
    parentId: null,
    from: null,
    to: null,
    createdBy: 'u1',
    createdAt: 0,
  };
}

const palette = PALETTES.light;

describe('textLayout for a sticky', () => {
  it('keeps the largest size when the text is short', () => {
    expect(textLayout(object('sticky', 'Hi'), palette)?.fontSize).toBe(28);
  });

  it('gets smaller as the text grows', () => {
    const short = textLayout(object('sticky', 'Hi'), palette)!.fontSize;
    const long = textLayout(object('sticky', 'word '.repeat(20)), palette)!.fontSize;
    expect(long).toBeLessThan(short);
  });

  it('stops at size 10 when the text is very long', () => {
    expect(textLayout(object('sticky', 'word '.repeat(500)), palette)?.fontSize).toBe(10);
  });

  it('ends overflowing text in an ellipsis', () => {
    expect(textLayout(object('sticky', 'Hi'), palette)?.ellipsis).toBe(true);
  });
});

describe('textLayout ellipsis', () => {
  it('is off for a rectangle, which wraps and is not cut with an ellipsis', () => {
    expect(textLayout(object('rect', 'Hi'), palette)?.ellipsis).toBe(false);
  });

  it('is on for a one-line label such as a frame title', () => {
    expect(textLayout(object('frame', 'Hi'), palette)?.ellipsis).toBe(true);
  });
});

describe('textLayout for a connector', () => {
  /** The point of the line that the label is put around: 9 px below its top. */
  const centre = (points: number[]) => {
    const { x, y, w } = textLayout(object('connector', 'yes'), palette, points)!;
    return [x + w / 2, y + 9];
  };
  const a = { x: 100, y: 200 };
  const b = { x: 300, y: 50 };

  it('is halfway between the ends of a straight line', () => {
    expect(centre([a.x, a.y, b.x, b.y])).toEqual([200, 125]);
  });

  const anchors: Anchor[] = ['top', 'right', 'bottom', 'left'];
  const pairs = anchors.flatMap((from) => anchors.map((to): [Anchor, Anchor] => [from, to]));
  it.each(pairs.filter(([from, to]) => from !== to))(
    'is halfway between the ends from %s to %s',
    (from, to) => {
      expect(centre(elbowPoints(a, from, b, to))).toEqual([200, 125]);
    },
  );

  it.each([
    ['left', [76, 125]],
    ['right', [324, 125]],
    ['top', [200, 26]],
    ['bottom', [200, 224]],
  ] as const)('is on the detour from %s to %s', (side, expected) => {
    expect(centre(elbowPoints(a, side, b, side))).toEqual(expected);
  });
});
