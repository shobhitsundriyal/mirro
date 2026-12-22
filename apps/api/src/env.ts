import {
  loadEnv,
  logLevelSchema,
  nodeEnvSchema,
  portSchema,
  requireProductionSecrets,
  secretSchema,
} from '@mirro/shared/env';
import { z } from 'zod';

export const env = loadEnv(
  z.object({
    NODE_ENV: nodeEnvSchema,
    LOG_LEVEL: logLevelSchema,
    API_PORT: portSchema(4000),
    WEB_ORIGIN: z.url(),
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    JWT_SECRET: secretSchema,
    INTERNAL_SECRET: secretSchema,
    SYNC_INTERNAL_URL: z.url(),
    EVAL_HOOKS: z
      .string()
      .optional()
      .transform((value) => value === '1'),
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((value) => value === '1'),
  }),
);

requireProductionSecrets(env, {
  JWT_SECRET: env.JWT_SECRET,
  INTERNAL_SECRET: env.INTERNAL_SECRET,
});
