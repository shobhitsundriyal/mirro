import type { BoardObject } from '@mirro/shared';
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
