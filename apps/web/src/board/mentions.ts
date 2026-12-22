// The text side of @mentions: finding them, completing them and working out who was meant.

export interface Mentionable {
  id: string;
  name: string;
}

export interface Segment {
  text: string;
  mention: boolean;
}

export interface ActiveQuery {
  /** Where the "@" is. */
  start: number;
  query: string;
}

const BOUNDARY = /[\s\p{P}]/u;
const WORD = /[\p{L}\p{N}]/u;

const startsMention = (text: string, at: number) => at === 0 || BOUNDARY.test(text[at - 1]!);

/** Splits a body around "@Name" for each of the names, trying the longest first. */
export function mentionSegments(body: string, names: string[]): Segment[] {
  const tags = [...new Set(names)].sort((a, b) => b.length - a.length).map((name) => `@${name}`);
  const segments: Segment[] = [];
  let plainFrom = 0;
  for (let at = body.indexOf('@'); at !== -1; at = body.indexOf('@', at + 1)) {
    if (at < plainFrom || !startsMention(body, at)) continue;
    // "@Ana" is not a mention inside "@Anabel".
    const tag = tags.find((t) => body.startsWith(t, at) && !WORD.test(body[at + t.length] ?? ''));
    if (!tag) continue;
    if (at > plainFrom) segments.push({ text: body.slice(plainFrom, at), mention: false });
    segments.push({ text: tag, mention: true });
    plainFrom = at + tag.length;
  }
  if (plainFrom < body.length) segments.push({ text: body.slice(plainFrom), mention: false });
  return segments;
}

/** The "@query" the caret is at the end of, if any. Spaces are allowed, as names have them. */
export function activeQuery(text: string, caret: number): ActiveQuery | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf('@');
  if (start === -1 || !startsMention(before, start)) return null;
  const query = before.slice(start + 1);
  if (query.length > 80 || query.includes('\n') || /^\s/.test(query)) return null;
  return { start, query };
}

/** Members whose email, or name from any of its words on, starts with the query. */
export function matchMembers<M extends { name: string; email: string }>(
  members: M[],
  query: string,
): M[] {
  const wanted = query.toLowerCase();
  return members.filter((member) => {
    const words = member.name.toLowerCase().split(/\s+/);
    return (
      member.email.toLowerCase().startsWith(wanted) ||
      words.some((_, i) => words.slice(i).join(' ').startsWith(wanted))
    );
  });
}

export function applyChoice(text: string, active: ActiveQuery, caret: number, name: string) {
  const inserted = `@${name} `;
  const rest = text.slice(caret);
  return {
    text: text.slice(0, active.start) + inserted + (rest.startsWith(' ') ? rest.slice(1) : rest),
    caret: active.start + inserted.length,
  };
}

/** Of the members picked from the list, those still named in the text. */
export function mentionIds(text: string, chosen: Mentionable[]): string[] {
  const present = new Set(
    mentionSegments(
      text,
      chosen.map((member) => member.name),
    )
      .filter((segment) => segment.mention)
      .map((segment) => segment.text.slice(1)),
  );
  const ids = chosen.filter((member) => present.has(member.name)).map((member) => member.id);
  return [...new Set(ids)].slice(0, 20);
}
