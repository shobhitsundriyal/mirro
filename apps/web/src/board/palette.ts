// The canvas colours per theme. Konva cannot read CSS variables, so they are spelled out here;
// the board background is the page's. A theme is per viewer and is never written to the board.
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
    stroke: '#334155',
    frameBorder: '#94a3b8',
    frameTitle: '#475569',
    gripFill: '#ffffff',
    gripBorder: '#d1d5db',
    gripDot: '#6b7280',
    accent: '#2563eb',
    accentWash: 'rgba(37, 99, 235, 0.08)',
    handleFill: '#ffffff',
    cursorOutline: '#ffffff',
    onPeerColor: '#ffffff',
  },
  dark: {
    ink: '#e2e8f0',
    shapeFill: '#1e293b',
    stroke: '#cbd5e1',
    frameBorder: '#64748b',
    frameTitle: '#cbd5e1',
    gripFill: '#1e293b',
    gripBorder: '#475569',
    gripDot: '#cbd5e1',
    accent: '#60a5fa',
    accentWash: 'rgba(96, 165, 250, 0.12)',
    handleFill: '#1e293b',
    cursorOutline: '#0f172a',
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
