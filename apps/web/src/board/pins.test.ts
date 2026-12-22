import type { Comment } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { cornerOf, DRAFT_PIN, layoutPins, middleOf, pinsOf } from './pins';

const root = (id: string, resolved = false): Comment => ({
  id,
  boardId: 'board',
  objectId: null,
  x: 1,
  y: 2,
  parentId: null,
  author: { id: 'u', name: 'ana' },
  isAi: false,
  body: 'hi',
  resolved,
  mentions: [],
  createdAt: '2026-01-01T00:00:00.000Z',
});

describe('pinsOf', () => {
  const threads = [root('open'), root('done', true)].map((r) => ({ root: r, replies: [] }));

  it('shows open threads, the selected one even if resolved, and the draft', () => {
    expect(pinsOf(threads, null, null).map((p) => p.id)).toEqual(['open']);
    const pins = pinsOf(threads, 'done', { x: 0, y: 0, objectId: null });
    expect(pins.map((p) => p.id)).toEqual(['open', 'done', DRAFT_PIN]);
    expect(pins[0]).toMatchObject({ label: 'Comment by ana, 0 replies', initial: 'A' });
    expect(pins[1]!.selected).toBe(true);
  });
});

describe('pin anchors', () => {
  it('uses the top-right corner of the box around a turned object', () => {
    expect(cornerOf({ x: 10, y: 10, w: 40, h: 20, rotation: 0 })).toEqual({ x: 50, y: 10 });
    const turned = cornerOf({ x: 10, y: 10, w: 40, h: 20, rotation: 90 });
    expect(turned.x).toBeCloseTo(10);
    expect(turned.y).toBeCloseTo(10);
  });

  it('finds the middle of a path by length', () => {
    expect(middleOf([0, 0, 10, 0])).toEqual({ x: 5, y: 0 });
    expect(middleOf([0, 0, 2, 0, 2, 8])).toEqual({ x: 2, y: 3 });
    expect(middleOf([3, 4, 3, 4])).toEqual({ x: 3, y: 4 });
  });
});

describe('layoutPins', () => {
  const view = { x: 100, y: 50, scale: 0.5 };
  const anchorOf = (id: string) => (id === 'box' ? { x: 20, y: 40 } : null);

  it('follows the object, spreading its pins by screen pixels', () => {
    const pin = { objectId: 'box', x: 0, y: 0 };
    expect(layoutPins([pin, pin], anchorOf, view)).toEqual([
      { x: 110, y: 70 },
      { x: 132, y: 70 },
    ]);
  });

  it('uses the stored point with no object, or when it is gone', () => {
    const pins = [
      { objectId: null, x: 10, y: 10 },
      { objectId: 'gone', x: 10, y: 10 },
    ];
    expect(layoutPins(pins, anchorOf, view)).toEqual([
      { x: 105, y: 55 },
      { x: 105, y: 55 },
    ]);
  });
});
