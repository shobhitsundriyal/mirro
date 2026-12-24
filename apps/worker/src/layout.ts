// Where the groups go: a grid of titled frames. The model decides the groups, never coordinates.
import { boundsOf, type AiEditRequest, type BoardObject } from '@mirro/shared';

import type { Group } from './actions/cluster';
import { boxesOf, clearLeft, union } from './place';

const NOTE_GAP = 20;
const PADDING = 24;
/** Wide enough for the title that is drawn above a frame. */
const FRAME_GAP = 80;

/** One frame's size, and where its notes sit inside it. Notes are not connectors. */
function arrangeGroup({ title, notes }: Group) {
  const boxes = notes.map((note) => boundsOf(note)!);
  const cellW = Math.max(...boxes.map((box) => box.right - box.left));
  const cellH = Math.max(...boxes.map((box) => box.bottom - box.top));
  const columns = Math.ceil(Math.sqrt(notes.length));
  const rows = Math.ceil(notes.length / columns);
  return {
    title,
    w: Math.ceil(2 * PADDING + columns * cellW + (columns - 1) * NOTE_GAP),
    h: Math.ceil(2 * PADDING + rows * cellH + (rows - 1) * NOTE_GAP),
    // A rotated note's corner (x, y) is not the top-left of the space it covers.
    notes: notes.map((note, i) => ({
      id: note.id,
      dx: PADDING + (i % columns) * (cellW + NOTE_GAP) + note.x - boxes[i]!.left,
      dy: PADDING + Math.floor(i / columns) * (cellH + NOTE_GAP) + note.y - boxes[i]!.top,
    })),
  };
}

export function layoutGroups(
  groups: Group[],
  board: readonly BoardObject[],
): Pick<AiEditRequest, 'create' | 'move'> {
  const perRow = Math.ceil(Math.sqrt(groups.length));
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  const frames = groups.map(arrangeGroup).map((frame, i) => {
    if (i > 0 && i % perRow === 0) {
      x = 0;
      y += rowHeight + FRAME_GAP;
      rowHeight = 0;
    }
    const placed = { ...frame, x, y };
    x += frame.w + FRAME_GAP;
    rowHeight = Math.max(rowHeight, frame.h);
    return placed;
  });

  const chosen = new Set(groups.flatMap((group) => group.notes.map((note) => note.id)));
  const start = union(groups.flatMap((group) => group.notes.map((note) => boundsOf(note)!)));
  const others = boxesOf(board.filter((object) => !chosen.has(object.id)));

  const top = Math.round(start.top);
  const size = {
    w: Math.max(...frames.map((frame) => frame.x + frame.w)),
    h: Math.max(...frames.map((frame) => frame.y + frame.h)),
  };
  const left = clearLeft({ left: Math.round(start.left), top }, size, others);

  const edit: Pick<AiEditRequest, 'create' | 'move'> = { create: [], move: [] };
  for (const frame of frames) {
    const id = crypto.randomUUID();
    edit.create.push({
      id,
      object: {
        type: 'frame',
        x: left + frame.x,
        y: top + frame.y,
        w: frame.w,
        h: frame.h,
        text: frame.title,
      },
    });
    for (const note of frame.notes) {
      edit.move.push({
        id: note.id,
        x: Math.round(left + frame.x + note.dx),
        y: Math.round(top + frame.y + note.dy),
        parentId: id,
      });
    }
  }
  return edit;
}
