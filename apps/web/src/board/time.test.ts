import { describe, expect, it } from 'vitest';

import { timeAgo } from './time';

describe('timeAgo', () => {
  const now = Date.parse('2026-06-15T12:00:00Z');
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

  it('words recent times relative to now', () => {
    expect(timeAgo(ago(10), now)).toBe('just now');
    expect(timeAgo(ago(5 * 60), now)).toBe('5 min ago');
    expect(timeAgo(ago(3 * 3600), now)).toBe('3 h ago');
    expect(timeAgo(ago(86_400), now)).toBe('1 day ago');
    expect(timeAgo(ago(6 * 86_400), now)).toBe('6 days ago');
  });

  it('gives a date from a week on', () => {
    const iso = ago(7 * 86_400);
    expect(timeAgo(iso, now)).toBe(new Date(iso).toLocaleDateString());
  });

  it('treats a time slightly in the future as now', () => {
    expect(timeAgo(ago(-30), now)).toBe('just now');
  });
});
