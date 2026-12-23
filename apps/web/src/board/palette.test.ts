import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PEN_COLOR,
  inkOn,
  MARKER_OPACITY,
  PALETTES,
  penColor,
  SHAPE_FILLS,
} from './palette';

describe('penColor', () => {
  it("draws the default pen in the theme's ink in both palettes", () => {
    for (const palette of Object.values(PALETTES)) {
      expect(penColor(DEFAULT_PEN_COLOR, palette)).toBe(palette.ink);
    }
  });
});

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
