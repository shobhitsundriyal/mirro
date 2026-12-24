import { createDb, pingDb } from '@mirro/db';
import { Redis } from 'ioredis';
import { createAiQueue } from './ai-queue.js';
import { buildApp } from './app.js';
import { env } from './env.js';
import { createSyncClient } from '@mirro/shared/sync-client';

const isDev = env.NODE_ENV === 'development';

const { db, pool } = createDb(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL);
const aiQueue = createAiQueue(redis, (err) => app.log.error({ err }, 'AI queue error'));

const app = buildApp({
  db,
  aiQueue,
  jwtSecret: env.JWT_SECRET,
  sync: createSyncClient({ url: env.SYNC_INTERNAL_URL, secret: env.INTERNAL_SECRET }),
  evalHooks: env.EVAL_HOOKS,
  corsOrigin: env.WEB_ORIGIN,
  trustProxy: env.TRUST_PROXY,
  logger: isDev
    ? { level: env.LOG_LEVEL, transport: { target: 'pino-pretty' } }
    : { level: env.LOG_LEVEL },
  checks: {
    db: () => pingDb(pool),
    redis: () => redis.ping(),
  },
});

redis.on('error', (err: Error) => app.log.error({ err }, 'redis connection error'));

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    await aiQueue.close();
    redis.disconnect();
    await pool.end();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: env.API_PORT, host: '0.0.0.0' });
