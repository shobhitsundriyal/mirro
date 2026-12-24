import { createObjectInputSchema } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import { object } from './fixtures';
import { layoutIdeas } from './ideas-layout';

const ideas = (count: number) => Array.from({ length: count }, (_, i) => `Idea ${i}`);
const made = (...args: Parameters<typeof layoutIdeas>) =>
  layoutIdeas(...args).create.map((created) => created.object);

describe('layoutIdeas', () => {
  it('makes a grid of lime notes in reading order, centred on the point', () => {
    const notes = made(ideas(5), { x: 100, y: 50 }, []);
    // Three columns and two rows: 640 by 340.
    expect(notes.map(({ x, y }) => [x, y])).toEqual([
      [-220, -120],
      [0, -120],
      [220, -120],
      [-220, 60],
      [0, 60],
    ]);
    expect(notes.map((note) => note.text)).toEqual(ideas(5));
    for (const note of notes) {
      expect(createObjectInputSchema.safeParse(note).success).toBe(true);
      expect(note).toMatchObject({ type: 'sticky', variant: 'lime', w: 200, h: 160 });
      expect(note.parentId).toBeNull();
    }
  });

  it('rounds the coordinates', () => {
    expect(made(ideas(1), { x: 0.4, y: 0.7 }, [])[0]).toMatchObject({ x: -100, y: -79 });
  });

  it('goes right of everything where the point is taken', () => {
    const board = [object('a', { x: -50, y: -50 }), object('b', { x: 900, y: 400 })];
    const notes = made(ideas(4), { x: 0, y: 0 }, board);
    expect(Math.min(...notes.map((note) => note.x))).toBeGreaterThan(1000);
    expect(notes[0]!.y).toBe(-170);
  });
});
