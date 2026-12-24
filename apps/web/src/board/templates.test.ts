import { createObjectInputSchema } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { TEMPLATES, templateSize } from './templates';

interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlap = (a: Area, b: Area) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A frame together with the title drawn above it. */
const titled = ({ x, y, w, h }: Area) => ({ x, y: y - 24, w, h: h + 24 });

const pairs = <T>(list: T[]) =>
  list.flatMap((a, i) => list.slice(i + 1).map((b) => [a, b] as const));

describe.each(TEMPLATES)('the $name template', (template) => {
  const { frames } = template;
  const items = frames.flatMap((frame) => frame.items);

  it('holds only valid objects, with every note in a named colour', () => {
    for (const item of items) {
      expect(createObjectInputSchema.safeParse(item).success).toBe(true);
      if (item.type === 'sticky') expect(item.variant).not.toBe('default');
    }
  });

  it('keeps frames apart, and items apart inside their frames', () => {
    for (const [a, b] of pairs(frames)) expect(overlap(titled(a), titled(b))).toBe(false);
    for (const frame of frames) {
      for (const [a, b] of pairs(frame.items)) expect(overlap(a, b)).toBe(false);
      for (const item of frame.items) {
        expect(item.x).toBeGreaterThanOrEqual(0);
        expect(item.y).toBeGreaterThanOrEqual(0);
        expect(item.x + item.w).toBeLessThanOrEqual(frame.w);
        expect(item.y + item.h).toBeLessThanOrEqual(frame.h);
      }
    }
  });

  it('starts at its own top-left corner', () => {
    expect(Math.min(...frames.map((frame) => frame.x))).toBe(0);
    expect(Math.min(...frames.map((frame) => frame.y))).toBe(0);
    expect(templateSize(template).w).toBeGreaterThan(0);
  });
});
