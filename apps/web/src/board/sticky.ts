// Sticky note colours, the same pastels in both themes.
import type { BoardObject } from '@mirro/shared';

const STICKY_COLORS: Record<string, string> = {
  default: '#fde68a',
  pink: '#fbcfe8',
  orange: '#fed7aa',
  green: '#bbf7d0',
  blue: '#bfdbfe',
  purple: '#ddd6fe',
};

export function stickyFill({ fill, variant }: Pick<BoardObject, 'fill' | 'variant'>): string {
  return fill ?? STICKY_COLORS[variant] ?? STICKY_COLORS.default!;
}
