import { loadEnv, logLevelSchema, nodeEnvSchema, portSchema } from '@mirro/shared/env';
import { z } from 'zod';

export const env = loadEnv(
  z.object({
    NODE_ENV: nodeEnvSchema,
    LOG_LEVEL: logLevelSchema,
    API_PORT: portSchema(4000),
    WEB_ORIGIN: z.url(),
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
  }),
);
