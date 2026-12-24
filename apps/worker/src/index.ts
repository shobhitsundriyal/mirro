import { createDb } from '@mirro/db';
import { createSyncClient } from '@mirro/shared/sync-client';
import { Redis } from 'ioredis';
import pino from 'pino';
import { env } from './env.js';
import { createGroqProvider } from './groq.js';
import { createAiWorker } from './worker.js';

const logger = pino({
  level: env.LOG_LEVEL,
  ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
});

const { db, pool } = createDb(env.DATABASE_URL);

// BullMQ needs maxRetriesPerRequest: null on its blocking connection.
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
connection.on('error', (err: Error) => logger.error({ err }, 'redis connection error'));

if (!env.GROQ_API_KEY) logger.warn({}, 'GROQ_API_KEY is not set, so AI requests will fail');

const worker = createAiWorker({
  connection,
  db,
  sync: createSyncClient({ url: env.SYNC_INTERNAL_URL, secret: env.INTERNAL_SECRET }),
  provider: createGroqProvider({ apiKey: env.GROQ_API_KEY, baseUrl: env.GROQ_BASE_URL, logger }),
  models: { main: env.AI_MODEL, backup: env.AI_BACKUP_MODEL },
  logger,
});

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  try {
    await worker.close();
    connection.disconnect();
    await pool.end();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
