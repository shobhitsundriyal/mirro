// Node only. Exposed as `@mirro/shared/env` and kept out of the browser entry.
import { z } from 'zod';

export function loadEnv<S extends z.ZodType>(
  schema: S,
  source: Record<string, string | undefined> = process.env,
): z.output<S> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  // Names and problems only: the values may be secrets.
  const lines = result.error.issues.map(
    (issue) => `  ${issue.path.join('.') || '(environment)'}: ${issue.message}`,
  );
  console.error(`Invalid environment variables:\n${lines.join('\n')}`);
  process.exit(1);
}

export const nodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');

export const portSchema = (defaultPort: number) =>
  z.coerce.number().int().min(1).max(65535).default(defaultPort);

export const logLevelSchema = z
  .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  .default('info');
