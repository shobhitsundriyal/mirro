import type { z } from 'zod';

/** Asserts that a value has the contract's shape, and returns it typed. */
export function shape<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new Error(
    `Unexpected shape: ${JSON.stringify(result.error.issues)} in ${JSON.stringify(value)}`,
  );
}
