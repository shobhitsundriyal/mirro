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
    SYNC_PORT: portSchema(4001),
    DATABASE_URL: z.url(),
    JWT_SECRET: secretSchema,
    INTERNAL_SECRET: secretSchema,
  }),
);

requireProductionSecrets(env, {
  JWT_SECRET: env.JWT_SECRET,
  INTERNAL_SECRET: env.INTERNAL_SECRET,
});
