// The decorative picture on a board's card. It is made from the board's id alone, so a board
// always looks the same without anything being stored.

/** Sticky-note colours for covers, the sign-in art and workspace squares. Same in both themes. */
export const NOTE_COLORS = [
  '#c5ee5a',
  '#ff9ecb',
  '#8ce0a8',
  '#ffab6b',
  '#9cc4ff',
  '#c9b1ff',
] as const;

export const COVER_WIDTH = 320;
export const COVER_HEIGHT = 180;
const BACKGROUNDS = 5;

export interface CoverShape {
  x: number;
  y: number;
  width: number;
  height: number;
  /** A sticky note's colour, or null for a rounded box. */
  color: string | null;
}

export interface CoverLink {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Cover {
  /** 1 to 5, matching --cover-1 to --cover-5. */
  background: number;
  shapes: CoverShape[];
  links: CoverLink[];
}

/** FNV-1a. */
function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    value = Math.imul(value ^ text.charCodeAt(i), 0x01000193);
  }
  return value >>> 0;
}

/** Mulberry32: a small seeded generator of numbers from 0 up to 1. */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Neighbouring places in the grid of three by two.
const NEIGHBOURS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [3, 4],
  [4, 5],
  [0, 3],
  [1, 4],
  [2, 5],
];

export function boardCover(boardId: string): Cover {
  const random = generator(hash(boardId));
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));

  const background = int(1, BACKGROUNDS);
  const shapes = Array.from({ length: 6 }, (_, i): CoverShape => {
    const x = 24 + (i % 3) * 98 + int(-8, 12);
    const y = 22 + Math.floor(i / 3) * 76 + int(-6, 10);
    return random() < 0.72
      ? { x, y, width: 56, height: 52, color: NOTE_COLORS[int(0, NOTE_COLORS.length - 1)]! }
      : { x, y: y + 6, width: 66, height: 40, color: null };
  });

  const pairs = [...NEIGHBOURS];
  const links = Array.from({ length: 3 }, (): CoverLink => {
    const [from, to] = pairs.splice(int(0, pairs.length - 1), 1)[0]!;
    const a = shapes[from]!;
    const b = shapes[to]!;
    return {
      x1: a.x + a.width / 2,
      y1: a.y + a.height / 2,
      x2: b.x + b.width / 2,
      y2: b.y + b.height / 2,
    };
  });

  return { background, shapes, links };
}
