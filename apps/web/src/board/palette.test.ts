import { describe, expect, it } from 'vitest';

import { inkOn, MARKER_OPACITY, PALETTES, SHAPE_FILLS } from './palette';

describe('SHAPE_FILLS', () => {
  it('are hex colours as see-through as the marker pen', () => {
    for (const { value } of SHAPE_FILLS) {
      expect(value).toMatch(/^#[0-9a-f]{8}$/);
      expect(parseInt(value.slice(7), 16) / 255).toBeCloseTo(MARKER_OPACITY, 2);
    }
  });

  it("take the theme's ink for their text", () => {
    for (const palette of Object.values(PALETTES)) {
      for (const { value } of SHAPE_FILLS) expect(inkOn(value, palette)).toBe(palette.ink);
    }
  });
});
