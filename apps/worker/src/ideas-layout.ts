// Ideas as a grid of sticky notes, in reading order.
import { type AiEditRequest, type BoardObject, boxesOf, clearLeft } from '@mirro/shared';

import { NOTE } from './summary-layout';

const GAP = 20;

/** Centred on `at`, or right of everything where that would cover something. */
export function layoutIdeas(
  ideas: readonly string[],
  at: { x: number; y: number },
  board: readonly BoardObject[],
): Pick<AiEditRequest, 'create' | 'move'> {
  const columns = Math.ceil(Math.sqrt(ideas.length));
  const rows = Math.ceil(ideas.length / columns);
  const size = { w: columns * (NOTE.w + GAP) - GAP, h: rows * (NOTE.h + GAP) - GAP };
  const top = Math.round(at.y - size.h / 2);
  const left = clearLeft({ left: Math.round(at.x - size.w / 2), top }, size, boxesOf(board));

  return {
    create: ideas.map((text, i) => ({
      id: crypto.randomUUID(),
      object: {
        type: 'sticky',
        variant: 'lime',
        x: left + (i % columns) * (NOTE.w + GAP),
        y: top + Math.floor(i / columns) * (NOTE.h + GAP),
        ...NOTE,
        text,
        parentId: null,
      },
    })),
    move: [],
  };
}
