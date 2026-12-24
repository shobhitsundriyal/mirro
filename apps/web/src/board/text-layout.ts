// Where an object's text sits and how it looks. The canvas and the text editor both read this, so
// what is typed stays where it is drawn.
import type { BoardObject } from '@mirro/shared';

import { fitFontSize } from './geometry';
import { inkOn, type Palette } from './palette';
import { stickyFill } from './sticky';

export const TEXT_FONT = 'system-ui, sans-serif';
export const LINE_HEIGHT = 1.25;

export interface TextLayout {
  /** The box, in the coordinates of the object's canvas node. */
  x: number;
  y: number;
  w: number;
  h: number;
  padding: number;
  align: 'left' | 'center';
  vertical: 'top' | 'middle';
  fontSize: number;
  bold: boolean;
  color: string;
  singleLine: boolean;
  /** Whether text that does not fit ends in "…" rather than being cut off silently. */
  ellipsis: boolean;
}

/** What the canvas and the export give a Konva text node, so that both wrap it alike. */
export function labelTextAttrs(text: string, layout: TextLayout) {
  return {
    width: layout.w,
    height: layout.h,
    padding: layout.padding,
    align: layout.align,
    verticalAlign: layout.vertical,
    text,
    fontSize: layout.fontSize,
    fontStyle: layout.bold ? 'bold' : 'normal',
    fontFamily: TEXT_FONT,
    lineHeight: LINE_HEIGHT,
    wrap: layout.singleLine ? 'none' : 'word',
    ellipsis: layout.ellipsis,
  };
}

/** A one-line label: `h` is the height of that line. */
function label(x: number, y: number, w: number, fontSize: number, color: string): TextLayout {
  return {
    x,
    y,
    w,
    h: fontSize * LINE_HEIGHT,
    padding: 0,
    align: 'center',
    vertical: 'top',
    fontSize,
    bold: false,
    color,
    singleLine: true,
    ellipsis: true,
  };
}

/** Null for a drawing, which has no text. `connectorPoints` is needed for a connector only. */
export function textLayout(
  object: BoardObject,
  palette: Palette,
  connectorPoints: number[] = [],
): TextLayout | null {
  const { type, variant, text, w, h } = object;
  const box: TextLayout = {
    x: 0,
    y: 0,
    w,
    h,
    padding: 0,
    align: 'left',
    vertical: 'top',
    fontSize: 16,
    bold: false,
    color: palette.ink,
    singleLine: false,
    ellipsis: false,
  };
  const centred = (padding: number): TextLayout => ({
    ...box,
    padding,
    align: 'center',
    vertical: 'middle',
    fontSize: fitFontSize(text, w, h, 20, 10),
    color: inkOn(object.fill, palette),
  });

  switch (type) {
    case 'sticky':
      // Shrinks to size 10 first; past that the text is cut with "…", since a note has a fixed size.
      return {
        ...box,
        padding: 12,
        fontSize: fitFontSize(text, w, h),
        color: inkOn(stickyFill(object), palette),
        ellipsis: true,
      };
    case 'rect':
      return centred(10);
    case 'ellipse': {
      if (variant !== 'actor') return centred(12);
      // Under the figure, and wider than it, since actors are narrow.
      const width = Math.max(w, 140);
      return label((w - width) / 2, h + 4, width, 14, palette.ink);
    }
    case 'text':
      return {
        ...box,
        fontSize: variant === 'heading' ? 36 : variant === 'body' ? 16 : 22,
        bold: variant === 'heading',
        color: object.fill ?? palette.ink,
      };
    case 'frame':
      return { ...label(0, -24, w, 16, palette.frameTitle), align: 'left', bold: true };
    case 'connector': {
      // On the line: halfway along its middle segment.
      const start = Math.max(0, 2 * (Math.floor(connectorPoints.length / 4) - 1));
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = connectorPoints.slice(start, start + 4);
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      return label(midX - 70, midY - 9, 140, 14, palette.ink);
    }
    case 'draw':
      return null;
  }
}
