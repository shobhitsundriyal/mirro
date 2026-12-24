// How notes and other items are put to the model: short ids in reading order, and texts that fit.
import type { BoardObject } from '@mirro/shared';

/** Keeps a full request inside the provider's tokens-per-minute limit. */
const MAX_TEXT_BYTES = 12_000;

const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

/** At most `max` bytes, cut between characters so no surrogate pair is halved. */
function truncate(text: string, max: number): string {
  let used = 0;
  let end = 0;
  for (const char of text) {
    used += bytes(char);
    if (used > max) break;
    end += char.length;
  }
  return text.slice(0, end);
}

/** Trims only the longest texts, all to the same length, until the total fits. */
function fit(texts: string[]): string[] {
  const sizes = texts.map(bytes).sort((a, b) => a - b);
  let left = MAX_TEXT_BYTES;
  for (const [index, size] of sizes.entries()) {
    const share = Math.floor(left / (sizes.length - index));
    if (size > share) return texts.map((text) => truncate(text, share));
    left -= size;
  }
  return texts;
}

/** Objects in reading order under short ids, with their texts cut to fit together. */
export function aliasObjects(objects: readonly BoardObject[]) {
  const ordered = [...objects].sort((a, b) => a.y - b.y || a.x - b.x);
  const texts = fit(ordered.map((object) => object.text));
  const aliases = new Map(ordered.map((object, index) => [`n${index + 1}`, object]));
  return { aliases, texts };
}

export function aliasNotes(notes: readonly BoardObject[]) {
  const { aliases, texts } = aliasObjects(notes);
  const user = JSON.stringify({ notes: texts.map((text, i) => ({ id: `n${i + 1}`, text })) });
  return { aliases, user };
}
