// The size rules of an exported file: how sharp a picture can be, and what the file is called.
// Pure.
import type { Box } from './geometry';

const MAX_SCALE = 2;
/** The longest side a browser's canvas can safely have, in pixels. */
const MAX_SIDE = 16_384;
/** Below this, nothing in the picture could be read. */
export const MIN_SCALE = 0.1;
/** Picture areas in pixels, tried in turn: iOS allows far less than a desktop does. */
export const PICTURE_AREAS = [64_000_000, 4096 * 4096, 4_000_000];

/** Pixels per board unit for a picture of these bounds. */
export function pictureScale({ w, h }: Box, maxArea: number): number {
  return Math.min(MAX_SCALE, MAX_SIDE / Math.max(w, h), Math.sqrt(maxArea / (w * h)));
}

/** The smallest box of whole numbers that holds this one. */
export function wholeBounds({ x, y, w, h }: Box): Box {
  const left = Math.floor(x);
  const top = Math.floor(y);
  return { x: left, y: top, w: Math.ceil(x + w) - left, h: Math.ceil(y + h) - top };
}

export type ExportFormat = 'png' | 'svg' | 'pdf';

const MAX_NAME = 80;

/** The board's title made safe as a file name, in any script. */
export function exportFileName(title: string, format: ExportFormat): string {
  const cleaned = title
    .replace(/\s+/g, ' ')
    // Control characters, lone surrogates and what some file system refuses.
    .replace(/[\p{Cc}\p{Cs}\\/:*?"<>|]/gu, '');
  // By code point, so that no surrogate pair is cut in two.
  const short = Array.from(cleaned.replace(/ +/g, ' ').replace(/^[ .]+/, ''))
    .slice(0, MAX_NAME)
    .join('')
    .replace(/[ .]+$/, '');
  return `${short || 'board'}.${format}`;
}
