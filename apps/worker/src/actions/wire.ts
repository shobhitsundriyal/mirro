// What every kind of request and answer needs.
import { z } from 'zod';

const MAX_TITLE_LENGTH = 60;

/** The schema as the provider takes it. */
export function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const result: Record<string, unknown> = z.toJSONSchema(schema);
  delete result.$schema;
  return result;
}

/** Trimmed, and cut between characters. */
export const cut = (text: string, max: number) => [...text.trim()].slice(0, max).join('').trim();

/** Ends after a whole word, where the script has spaces to end at. */
export function cutAtWord(text: string, max: number): string {
  const characters = [...text.trim()];
  if (characters.length <= max) return characters.join('');
  const kept = characters.slice(0, max + 1).join('');
  const space = kept.search(/\s\S*$/);
  return (
    space > kept.length / 2 ? kept.slice(0, space) : characters.slice(0, max).join('')
  ).trim();
}

export const tidyTitle = (title: string) => cut(title, MAX_TITLE_LENGTH);
