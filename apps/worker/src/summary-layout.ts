// A summary in a titled frame: the text, then the action items as sticky notes.
import {
  type AiEditRequest,
  type BoardObject,
  type CreateObjectInput,
  boxesOf,
  clearLeft,
  unionBounds,
} from '@mirro/shared';

import type { Summary } from './actions/summary';

const PADDING = 40;
const WIDTH = 640;
const GAP = 20;
/** The size of the notes the AI writes. */
export const NOTE = { w: 200, h: 160 };
const PER_ROW = 3;
/** Between the chosen notes and the frame. */
const BESIDE_GAP = 80;
// The canvas's line height, and the sizes of its body and default text.
const LINE_HEIGHT = 1.25;
const BODY_SIZE = 16;
const HEADING_SIZE = 22;

/** Latin, Greek and Cyrillic letters are narrow. Others, such as Hindi or Chinese, get a full em. */
const NARROW = /[\u0020-\u04FF\u2010-\u205E]/;

/** The width of a narrow letter, in ems. Capitals and digits are wider than the average. */
function emsOf(character: string): number {
  if (/[MWm@%]/.test(character)) return 0.92;
  if (/\p{Lu}/u.test(character)) return 0.7;
  return /\d/.test(character) ? 0.64 : 0.52;
}

/** Errs on the tall side: a canvas text box that is too short cuts its last lines off. */
export function textHeight(text: string, fontSize: number, width: number): number {
  let lines = 0;
  /** How much of the counted lines is expected to stay empty. */
  let slack = 0;
  let spare = false;
  for (const paragraph of text.split('\n')) {
    const characters = [...paragraph];
    const wide = characters.some((character) => !NARROW.test(character));
    let ems = 0;
    for (const character of characters) {
      if (!wide) ems += emsOf(character);
      else ems += NARROW.test(character) ? 0.6 : 1.05;
    }
    // Wrapping at words leaves some of each line empty.
    const exact = (ems * fontSize) / (width * (wide ? 0.85 : 0.92));
    const whole = Math.max(1, Math.ceil(exact));
    lines += whole;
    slack += whole - exact;
    spare ||= wide;
  }
  if (spare || slack < 0.1) lines += 1;
  return Math.ceil(lines * fontSize * LINE_HEIGHT);
}

/** Right of the chosen notes, which are not moved. */
export function layoutSummary(
  { title, summary, actions }: Summary,
  notes: readonly BoardObject[],
  board: readonly BoardObject[],
): Pick<AiEditRequest, 'create' | 'move'> {
  // Positions within the frame's padding.
  const parts: CreateObjectInput[] = [];
  let height = textHeight(summary, BODY_SIZE, WIDTH);
  parts.push({ type: 'text', variant: 'body', x: 0, y: 0, w: WIDTH, h: height, text: summary });
  if (actions.length > 0) {
    height += GAP;
    const heading = Math.ceil(HEADING_SIZE * LINE_HEIGHT) + 4;
    parts.push({ type: 'text', x: 0, y: height, w: WIDTH, h: heading, text: 'Action items' });
    height += heading + GAP;
    actions.forEach(({ text, owner }, i) => {
      parts.push({
        type: 'sticky',
        variant: 'lime',
        x: (i % PER_ROW) * (NOTE.w + GAP),
        y: height + Math.floor(i / PER_ROW) * (NOTE.h + GAP),
        ...NOTE,
        text: owner ? `${text} — ${owner}` : text,
      });
    });
    height += Math.ceil(actions.length / PER_ROW) * (NOTE.h + GAP) - GAP;
  }

  const size = { w: WIDTH + 2 * PADDING, h: height + 2 * PADDING };
  const chosen = unionBounds(boxesOf(notes));
  const top = Math.round(chosen.top);
  const left = clearLeft({ left: Math.ceil(chosen.right) + BESIDE_GAP, top }, size, boxesOf(board));

  const frameId = crypto.randomUUID();
  return {
    create: [
      { id: frameId, object: { type: 'frame', x: left, y: top, ...size, text: title } },
      ...parts.map((part) => ({
        id: crypto.randomUUID(),
        object: {
          ...part,
          x: left + PADDING + part.x,
          y: top + PADDING + part.y,
          parentId: frameId,
        },
      })),
    ],
    move: [],
  };
}
