import { describe, expect, it } from 'vitest';

import { elbowPoints } from './elbow';
import type { Anchor } from './objects';

const a = { x: 100, y: 200 };
const b = { x: 300, y: 50 };

describe('elbowPoints', () => {
  it.each([
    ['left', [100, 200, 76, 200, 76, 50, 300, 50]],
    ['right', [100, 200, 324, 200, 324, 50, 300, 50]],
    ['top', [100, 200, 100, 26, 300, 26, 300, 50]],
    ['bottom', [100, 200, 100, 224, 300, 224, 300, 50]],
  ] as const)('goes round the outside for %s to %s', (side, points) => {
    expect(elbowPoints(a, side, b, side)).toEqual(points);
  });

  const anchors: Anchor[] = ['top', 'right', 'bottom', 'left', 'center'];
  const others = anchors.flatMap((from) =>
    anchors
      .filter((to) => from !== to || from === 'center')
      .map((to): [Anchor, Anchor] => [from, to]),
  );
  it.each(others)('turns halfway for %s to %s', (from, to) => {
    const sideways = [from, to].some((anchor) => anchor === 'left' || anchor === 'right');
    expect(elbowPoints(a, from, b, to)).toEqual(
      sideways ? [100, 200, 200, 200, 200, 50, 300, 50] : [100, 200, 100, 125, 300, 125, 300, 50],
    );
  });
});
