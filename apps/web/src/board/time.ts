// Times as the version history words them.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const fullDate = (iso: string): string => new Date(iso).toLocaleString();

/** "5 min ago". Anything a week old or more is given as a date. */
export function timeAgo(iso: string, now: number): string {
  // The server's clock may be a little ahead of this one.
  const age = Math.max(0, now - Date.parse(iso));
  if (age < MINUTE) return 'just now';
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`;
  const days = Math.floor(age / DAY);
  if (days < 7) return days === 1 ? '1 day ago' : `${days} days ago`;
  return new Date(iso).toLocaleDateString();
}
