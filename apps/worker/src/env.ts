import {
  loadEnv,
  logLevelSchema,
  nodeEnvSchema,
  requireProductionSecrets,
  secretSchema,
} from '@mirro/shared/env';
import { z } from 'zod';

// Compose passes an unset variable through as an empty string, which means "not set".
const optional = <S extends z.ZodType>(schema: S) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

export const env = loadEnv(
  z.object({
    NODE_ENV: nodeEnvSchema,
    LOG_LEVEL: logLevelSchema,
    REDIS_URL: z.url(),
    DATABASE_URL: z.url(),
    INTERNAL_SECRET: secretSchema,
    SYNC_INTERNAL_URL: z.url(),
    GROQ_API_KEY: optional(z.string().optional()),
    GROQ_BASE_URL: optional(z.url().default('https://api.groq.com/openai/v1')),
    AI_MODEL: optional(z.string().default('openai/gpt-oss-120b')),
    AI_BACKUP_MODEL: optional(z.string().default('openai/gpt-oss-20b')),
  }),
);

requireProductionSecrets(env, { INTERNAL_SECRET: env.INTERNAL_SECRET });
