// The canvas colours per theme. Konva cannot read CSS variables, so they are spelled out here.
// The board background is --canvas-bg in index.css, not in this file. A theme is per viewer and
// is never written to the board.
import type { Theme } from '../theme';

/** The pen's "Black", as stored on the board. */
export const DEFAULT_PEN_COLOR = '#1f2937';

/** How see-through the marker pen is. Shape fills match it. */
export const MARKER_OPACITY = 0.45;

const COLORS = [
  { name: 'Red', value: '#dc2626' },
  { name: 'Orange', value: '#ea580c' },
  { name: 'Green', value: '#16a34a' },
  { name: 'Blue', value: '#2563eb' },
  { name: 'Purple', value: '#7c3aed' },
];

export const PEN_COLORS = [{ name: 'Black', value: DEFAULT_PEN_COLOR }, ...COLORS];

const FILL_ALPHA = Math.round(MARKER_OPACITY * 255).toString(16);

/** Fills for shapes, as stored. Grey for black, which would hide text or vanish with the theme. */
export const SHAPE_FILLS = [{ name: 'Grey', value: '#64748b' }, ...COLORS].map(
  ({ name, value }) => ({ name, value: value + FILL_ALPHA }),
);

/** Ink for pale and for dark fills, whatever the theme. */
const DARK_INK = '#1f2937';
const LIGHT_INK = '#f8fafc';

export interface Palette {
  ink: string;
  shapeFill: string;
  /** Shape outlines and connectors. */
  stroke: string;
  frameBorder: string;
  frameTitle: string;
  gripFill: string;
  gripBorder: string;
  gripDot: string;
  /** Selection, marquee, connector preview and transformer. */
  accent: string;
  accentWash: string;
  handleFill: string;
  cursorOutline: string;
  /** Text on someone's presence colour. */
  onPeerColor: string;
}

export const PALETTES: Record<Theme, Palette> = {
  light: {
    ink: DARK_INK,
    shapeFill: '#ffffff',
    stroke: '#1d1c1a',
    frameBorder: '#8a9a80',
    frameTitle: '#4c5a46',
    gripFill: '#ffffff',
    gripBorder: '#c4c1bc',
    gripDot: '#5d5a56',
    accent: '#23492f',
    accentWash: 'rgba(35, 73, 47, 0.08)',
    handleFill: '#ffffff',
    cursorOutline: '#ffffff',
    onPeerColor: '#ffffff',
  },
  dark: {
    ink: '#f4f2ee',
    shapeFill: '#242427',
    stroke: '#f4f2ee',
    frameBorder: '#85817b',
    frameTitle: '#d6d2cb',
    gripFill: '#242427',
    gripBorder: '#4a4a50',
    gripDot: '#d6d2cb',
    accent: '#c5ee5a',
    accentWash: 'rgba(197, 238, 90, 0.12)',
    handleFill: '#242427',
    cursorOutline: '#1d1d20',
    onPeerColor: '#ffffff',
  },
};

/** WCAG relative luminance of `#rgb` or `#rrggbb`; null for anything else. */
function luminance(color: string): number | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex;
  const [r, g, b] = [0, 2, 4].map((at) => {
    const value = parseInt(full.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/**
 * Text that reads on this fill. Without a fill we can measure, the theme's ink: that includes
 * the see-through fills (`#rrggbbaa`), where the board behind decides what reads.
 */
export function inkOn(fill: string | null, palette: Palette): string {
  const value = fill === null ? null : luminance(fill);
  if (value === null) return palette.ink;
  return value > 0.179 ? DARK_INK : LIGHT_INK;
}

/** The default black would vanish on a dark board, so it is drawn in the theme's ink. */
export function penColor(color: string | null, palette: Palette): string {
  return color === null || color.toLowerCase() === DEFAULT_PEN_COLOR ? palette.ink : color;
}
