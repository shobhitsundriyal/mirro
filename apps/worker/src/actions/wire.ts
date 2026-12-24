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

export const tidyTitle = (title: string) => cut(title, MAX_TITLE_LENGTH);
