// Sticky note colours, the same pastels in both themes.
import type { BoardObject } from '@mirro/shared';

const STICKY_COLORS: Record<string, string> = {
  default: '#ffd84d',
  lime: '#c5ee5a',
  pink: '#ff9ecb',
  orange: '#ffab6b',
  green: '#8ce0a8',
  blue: '#9cc4ff',
  purple: '#c9b1ff',
};

export function stickyFill({ fill, variant }: Pick<BoardObject, 'fill' | 'variant'>): string {
  return fill ?? STICKY_COLORS[variant] ?? STICKY_COLORS.default!;
}
