import { loadEnv, logLevelSchema, nodeEnvSchema } from '@mirro/shared/env';
import { z } from 'zod';

export const env = loadEnv(
  z.object({
    NODE_ENV: nodeEnvSchema,
    LOG_LEVEL: logLevelSchema,
    REDIS_URL: z.url(),
  }),
);
