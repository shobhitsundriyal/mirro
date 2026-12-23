import { describe, expect, it } from 'vitest';

import { inkOn, PALETTES } from './palette';
import { stickyFill } from './sticky';

const VARIANTS = ['default', 'lime', 'pink', 'orange', 'green', 'blue', 'purple'] as const;

const DARK_INK = '#1f2937';

describe('sticky fills', () => {
  it('keeps the notes already on boards yellow', () => {
    expect(stickyFill({ fill: null, variant: 'default' })).toBe('#ffd84d');
  });

  it('take the dark ink from inkOn in both palettes', () => {
    for (const palette of Object.values(PALETTES)) {
      for (const variant of VARIANTS) {
        const fill = stickyFill({ fill: null, variant });
        expect(inkOn(fill, palette)).toBe(DARK_INK);
      }
    }
  });
});
