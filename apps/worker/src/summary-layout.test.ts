import { createObjectInputSchema, type BoardObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';

import type { Summary } from './actions/summary';
import { object } from './fixtures';
import { layoutSummary, textHeight } from './summary-layout';

const notes = [object('a', { x: 0, y: 100 }), object('b', { x: 120, y: 260 })];
const summary = (text: string, actions: number): Summary => ({
  title: 'Summary',
  summary: text,
  actions: Array.from({ length: actions }, (_, i) => ({
    text: `Do thing ${i}`,
    owner: i === 0 ? 'Asha' : null,
  })),
});

function place(input: Summary, board: BoardObject[] = notes) {
  const edit = layoutSummary(input, notes, board);
  const [frame, ...parts] = edit.create.map((created) => created.object);
  return { edit, frame: frame!, parts, id: edit.create[0]!.id };
}

describe('layoutSummary', () => {
  it.each([
    ['a short one', 'Short.', 0],
    ['a long one with 8 actions', 'A sentence about the plan. '.repeat(44), 8],
    ['Hindi', 'यह योजना के बारे में है। '.repeat(48), 8],
    ['Chinese', '这是关于计划的总结。'.repeat(120), 8],
    ['many lines', 'a\n'.repeat(100), 3],
  ])('fits %s inside the frame without overlaps', (_, text, actions) => {
    const { edit, frame, parts, id } = place(summary(text, actions));
    expect(edit.move).toEqual([]);
    expect(parts).toHaveLength(actions ? 2 + actions : 1);
    for (const part of parts) {
      expect(createObjectInputSchema.safeParse(part).success).toBe(true);
      expect(part.parentId).toBe(id);
      expect(part.x).toBeGreaterThanOrEqual(frame.x + 40);
      expect(part.x + part.w).toBeLessThanOrEqual(frame.x + frame.w - 40);
      expect(part.y).toBeGreaterThanOrEqual(frame.y + 40);
      expect(part.y + part.h).toBeLessThanOrEqual(frame.y + frame.h - 40);
    }
    parts.forEach((a, i) =>
      parts.slice(i + 1).forEach((b) => {
        const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlap).toBe(false);
      }),
    );
  });

  it('writes the actions as lime notes, three in a row, with their owners', () => {
    const { parts } = place(summary('S', 4));
    const stickies = parts.filter((part) => part.type === 'sticky');
    expect(stickies.map((note) => [note.variant, note.w, note.h])).toEqual(
      Array(4).fill(['lime', 200, 160]),
    );
    expect(stickies.map((note) => note.text)).toEqual([
      'Do thing 0 — Asha',
      'Do thing 1',
      'Do thing 2',
      'Do thing 3',
    ]);
    expect(stickies[1]!.x - stickies[0]!.x).toBe(220);
    expect(stickies[3]).toMatchObject({ x: stickies[0]!.x, y: stickies[0]!.y + 180 });
    expect(parts.map((part) => part.text)).toContain('Action items');
  });

  it('leaves little room to spare under an English summary', () => {
    const english = 'The team wants to ship the new board in May. '.repeat(8).slice(0, 330);
    // Four lines on the canvas, 20 px each.
    expect(textHeight(english, 16, 640)).toBe(100);
    expect(textHeight(english.toUpperCase(), 16, 640)).toBeGreaterThan(100);
  });

  it('gives wide scripts more room', () => {
    expect(textHeight('漢'.repeat(500), 16, 640)).toBeGreaterThan(
      textHeight('a'.repeat(500), 16, 640),
    );
  });

  it('sits right of the chosen notes, or right of everything', () => {
    expect(place(summary('S', 0)).frame).toMatchObject({ x: 220 + 80, y: 100 });
    const inTheWay = object('c', { x: 500, y: 100 });
    const far = object('d', { x: 2000, y: 900 });
    expect(place(summary('S', 0), [...notes, inTheWay, far]).frame).toMatchObject({
      x: 2100 + 120,
      y: 100,
    });
  });
});
