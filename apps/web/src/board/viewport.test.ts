import type { BoardObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import type { Box } from './geometry';
import {
  contentBounds,
  createListCache,
  createPathCache,
  cullArea,
  dotGrid,
  fitView,
  paintedBounds,
  paintedContentBounds,
  rotatedBox,
  viewCentre,
  visibleObjects,
  zoomAbout,
} from './viewport';

function object(id: string, fields: Partial<BoardObject> = {}): BoardObject {
  return {
    id,
    type: 'rect',
    variant: 'default',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    rotation: 0,
    fill: null,
    stroke: null,
    z: 'a0',
    text: '',
    parentId: null,
    from: null,
    to: null,
    createdBy: 'test',
    createdAt: 0,
    ...fields,
  };
}

const connector = object('c', {
  type: 'connector',
  from: { objectId: 'a', anchor: 'right' },
  to: { objectId: 'b', anchor: 'left' },
});

const area: Box = { x: 0, y: 0, w: 1000, h: 1000 };
const ids = (objects: BoardObject[]) => objects.map((o) => o.id);

describe('bounds', () => {
  it('turns a box about its top-left corner', () => {
    const turned = rotatedBox(object('a', { x: 10, y: 20, rotation: 90 }));
    expect(turned.x).toBeCloseTo(-40);
    expect(turned.y).toBeCloseTo(20);
    expect(turned.w).toBeCloseTo(50);
    expect(turned.h).toBeCloseTo(100);
  });

  it('pads what is painted outside the box', () => {
    expect(paintedBounds(object('a'))).toEqual({ x: -30, y: -30, w: 160, h: 110 });
    expect(paintedBounds(connector)).toBeNull();
    expect(paintedBounds(connector, [0, 0, 10, 10])).toEqual({ x: -72, y: -72, w: 154, h: 154 });
  });
});

describe('culling', () => {
  it('takes rotation into account', () => {
    // Left of the area unturned; turned a half circle, it reaches back into it.
    const o = object('a', { x: -200, y: 500, w: 300 });
    expect(visibleObjects([{ ...o, x: -400 }], new Map(), area, new Set())).toEqual([]);
    const turned = { ...o, x: -200, rotation: 180 };
    expect(visibleObjects([turned], new Map(), area, new Set())).toEqual([]);
    const reaching = { ...o, x: 1200, rotation: 180 };
    expect(ids(visibleObjects([reaching], new Map(), area, new Set()))).toEqual(['a']);
  });

  it('keeps what it is told to, puts frames first and skips dangling connectors', () => {
    const objects = [
      object('near'),
      object('far', { x: 5000 }),
      object('kept', { x: 5000 }),
      object('frame', { type: 'frame' }),
      connector,
    ];
    const result = visibleObjects(objects, new Map(), area, new Set(['kept', 'c']));
    expect(ids(result)).toEqual(['frame', 'near', 'kept']);
  });

  it('shows a connector whose path crosses the area while both ends are off screen', () => {
    const paths = new Map([['c', [-500, 500, 1500, 500]]]);
    expect(ids(visibleObjects([connector], paths, area, new Set()))).toEqual(['c']);
  });

  it('redoes the area only when the screen leaves it or zooms far in', () => {
    const size = { width: 800, height: 600 };
    const first = cullArea(null, { x: 0, y: 0, scale: 1 }, size);
    expect(first).toEqual({ x: -400, y: -300, w: 1600, h: 1200 });
    expect(cullArea(first, { x: -399, y: 0, scale: 1 }, size)).toBe(first);
    expect(cullArea(first, { x: -401, y: 0, scale: 1 }, size)).not.toBe(first);
    expect(cullArea(first, { x: 0, y: 0, scale: 0.4 }, size)).not.toBe(first);
    expect(cullArea(first, { x: 0, y: 0, scale: 4 }, size)).not.toBe(first);
  });
});

describe('culling when everything is mounted', () => {
  const size = { width: 800, height: 600 };
  const view = { x: 0, y: 0, scale: 1 };
  const first = cullArea(null, view, size);
  const content: Box = { x: 0, y: 0, w: 500, h: 500 };
  const away = { x: -5000, y: -5000, scale: 1 };

  it('keeps the area wherever the screen goes', () => {
    expect(cullArea(first, away, size, content)).toBe(first);
    expect(cullArea(first, { ...view, scale: 0.1 }, size, content)).toBe(first);
  });

  it('still redoes it after zooming far in', () => {
    expect(cullArea(first, { ...view, scale: 4 }, size, content)).not.toBe(first);
  });

  it('redoes it once content reaches outside it and the screen has left', () => {
    const grown = { ...content, w: 6000 };
    expect(cullArea(first, away, size, grown)).not.toBe(first);
    expect(cullArea(first, view, size, grown)).toBe(first);
  });

  it('bounds everything painted', () => {
    expect(paintedContentBounds([], new Map())).toBeNull();
    expect(paintedContentBounds([object('a'), connector], new Map())).toEqual(
      paintedBounds(object('a')),
    );
  });

  it('keeps the previous list while it holds the same objects in the same order', () => {
    const cache = createListCache<BoardObject>();
    const a = object('a');
    const b = object('b');
    const list = cache([a, b]);
    expect(cache([a, b])).toBe(list);
    expect(cache([b, a])).not.toBe(list);
    expect(cache([a])).toEqual([a]);
    expect(cache([object('a')])[0]).not.toBe(a);
  });
});

describe('fit', () => {
  const size = { width: 1000, height: 500 };
  const limits = { min: 0.1, max: 4, padding: 50 };

  it('bounds every object and connector, turned ones included', () => {
    expect(contentBounds([], new Map())).toBeNull();
    const objects = [object('a'), object('b', { x: 300, rotation: 90 }), connector];
    const bounds = contentBounds(objects, new Map([['c', [0, 0, 400, 200]]]))!;
    expect(bounds.x).toBeCloseTo(0);
    expect(bounds.w).toBeCloseTo(400);
    expect(bounds.h).toBeCloseTo(200);
  });

  it('centres the content inside the padding', () => {
    const view = fitView({ x: 100, y: 100, w: 1800, h: 400 }, size, limits);
    expect(view).toEqual({ scale: 0.5, x: 0, y: 100 });
  });

  it('stays within the zoom limits', () => {
    expect(fitView({ x: 0, y: 0, w: 1e6, h: 10 }, size, limits).scale).toBe(0.1);
    expect(fitView({ x: 0, y: 0, w: 1, h: 1 }, size, limits).scale).toBe(4);
  });

  it('zooms about a screen point', () => {
    const view = zoomAbout({ x: 10, y: 20, scale: 1 }, { x: 110, y: 220 }, 2);
    expect(view).toEqual({ x: -90, y: -180, scale: 2 });
  });
});

describe('dot grid', () => {
  /** How far a coordinate is from a whole number of gaps after the board's origin. */
  const offGrid = (at: number, origin: number, gap: number) =>
    Math.abs((at - origin) / gap - Math.round((at - origin) / gap));

  it('is 24 pixels apart at 100%', () => {
    expect(dotGrid({ x: 0, y: 0, scale: 1 })).toEqual({ gap: 24, x: 0, y: 0 });
  });

  it('keeps the gap in range at every zoom, by powers of two', () => {
    for (let scale = 0.05; scale <= 4; scale += 0.01) {
      const { gap } = dotGrid({ x: 0, y: 0, scale });
      expect(gap).toBeGreaterThanOrEqual(16);
      expect(gap).toBeLessThan(32);
      const doublings = Math.log2(gap / (24 * scale));
      expect(doublings).toBeCloseTo(Math.round(doublings));
    }
    expect(dotGrid({ x: 0, y: 0, scale: 4 }).gap).toBe(24);
  });

  it('stays on the board through a pan and a zoom', () => {
    const start = { x: 5, y: 7, scale: 1 };
    const panned = { ...start, x: start.x + 103, y: start.y - 250 };
    const zoomed = zoomAbout(panned, { x: 400, y: 300 }, 0.3);
    for (const view of [start, panned, zoomed]) {
      const { gap, x, y } = dotGrid(view);
      expect(offGrid(x, view.x, gap)).toBeCloseTo(0);
      expect(offGrid(y, view.y, gap)).toBeCloseTo(0);
    }
  });

  it('keeps the offsets in [0, gap) at negative positions', () => {
    expect(dotGrid({ x: -10, y: -50, scale: 1 })).toEqual({ gap: 24, x: 14, y: 22 });
    expect(dotGrid({ x: -48, y: -1e-17, scale: 1 })).toEqual({ gap: 24, x: 0, y: 0 });
  });
});

describe('connector paths', () => {
  it('keeps the same array until the path changes', () => {
    const paths = createPathCache();
    const boxes: Record<string, Box> = {
      a: { x: 0, y: 0, w: 10, h: 10 },
      b: { x: 100, y: 0, w: 10, h: 10 },
    };
    const resolve = (id: string) => boxes[id];
    const first = paths([connector], resolve).get('c');
    expect(paths([connector], resolve).get('c')).toBe(first);
    boxes.b = { x: 200, y: 0, w: 10, h: 10 };
    expect(paths([connector], resolve).get('c')).toEqual([10, 5, 200, 5]);
  });
});

describe('viewCentre', () => {
  it('is the board point in the middle of the screen, panned and zoomed', () => {
    const view = { x: 100, y: -50, scale: 2 };
    expect(viewCentre(view, { width: 800, height: 600 })).toEqual({ x: 150, y: 175 });
  });
});
