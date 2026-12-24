import { describe, expect, it } from 'vitest';

import { clearLeft } from './place';

describe('clearLeft', () => {
  const others = [
    { left: 0, top: 0, right: 100, bottom: 100 },
    { left: 500, top: 0, right: 600.5, bottom: 100 },
  ];

  it('keeps a place that is clear', () => {
    expect(clearLeft({ left: 200, top: 0 }, { w: 200, h: 100 }, others)).toBe(200);
    expect(clearLeft({ left: 7, top: 0 }, { w: 200, h: 100 }, [])).toBe(7);
  });

  it('goes right of everything when the place is covered', () => {
    expect(clearLeft({ left: 50, top: 0 }, { w: 200, h: 100 }, others)).toBe(721);
  });
});
