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

export const secretSchema = z.string().min(32);

const DEV_SECRET_PREFIX = 'dev-only-';

/** Exits in production if any secret is still a committed dev placeholder. Names only. */
export function requireProductionSecrets(
  env: { NODE_ENV: string },
  secrets: Record<string, string>,
): void {
  if (env.NODE_ENV !== 'production') return;
  const names = Object.entries(secrets)
    .filter(([, value]) => value.startsWith(DEV_SECRET_PREFIX))
    .map(([name]) => name);
  if (names.length === 0) return;

  console.error(
    `Development placeholder secrets in production:\n${names.map((n) => `  ${n}`).join('\n')}`,
  );
  process.exit(1);
}

export const logLevelSchema = z
  .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
  .default('info');
