import { loadEnv, logLevelSchema, nodeEnvSchema, portSchema } from '@mirro/shared/env';
import { z } from 'zod';

export const env = loadEnv(
  z.object({
    NODE_ENV: nodeEnvSchema,
    LOG_LEVEL: logLevelSchema,
    SYNC_PORT: portSchema(4001),
    DATABASE_URL: z.url(),
  }),
);
