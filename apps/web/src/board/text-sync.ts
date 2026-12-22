// Pure index arithmetic for the text editor, which must keep a textarea in step with a Y.Text
// that other people are changing.

export type Delta = readonly {
  retain?: number | undefined;
  insert?: unknown;
  delete?: number | undefined;
}[];

/**
 * Where `position` ends up after `delta`. An insert exactly at the position stays after it,
 * unless `pushed` is set, which moves the position past the inserted text.
 */
export function mapIndex(position: number, delta: Delta, pushed = false): number {
  let result = position;
  let index = 0; // in the text as changed so far
  for (const op of delta) {
    if (op.retain !== undefined) {
      index += op.retain;
    } else if (op.insert !== undefined) {
      const length = typeof op.insert === 'string' ? op.insert.length : 1;
      if (index < result || (pushed && index === result)) result += length;
      index += length;
    } else if (op.delete !== undefined && index < result) {
      result -= Math.min(op.delete, result - index);
    }
  }
  return result;
}

/** True if `delta` removes the character at `position`. */
export function isDeleted(position: number, delta: Delta): boolean {
  let index = 0; // in the text before the change
  for (const op of delta) {
    if (op.retain !== undefined) {
      index += op.retain;
    } else if (op.delete !== undefined) {
      if (position >= index && position < index + op.delete) return true;
      index += op.delete;
    }
  }
  return false;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * The single edit that turns `before` into `after`. `caret` is where the user's cursor is in
 * `after`: nothing behind it changed, which places the edit correctly among repeated characters.
 */
export function diffText(before: string, after: string, caret: number) {
  const maxEnd = Math.min(before.length, after.length - caret);
  let end = 0;
  while (end < maxEnd && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  if (end > 0 && isLowSurrogate(before.charCodeAt(before.length - end))) end--;

  const maxStart = Math.min(before.length, after.length) - end;
  let start = 0;
  while (start < maxStart && before[start] === after[start]) start++;
  if (start > 0 && isHighSurrogate(before.charCodeAt(start - 1))) start--;

  return {
    start,
    removed: before.length - start - end,
    inserted: after.slice(start, after.length - end),
  };
}
