import { createDb, pingDb } from '@mirro/db';
import pino from 'pino';
import { env } from './env.js';
import { createSyncServer } from './server.js';

const logger = pino({
  level: env.LOG_LEVEL,
  ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
});

const { db, pool } = createDb(env.DATABASE_URL);

try {
  await pingDb(pool);
  logger.info('database reachable');
} catch (err) {
  logger.error({ err }, 'database unreachable at startup');
}

const server = createSyncServer({
  db,
  logger,
  jwtSecret: env.JWT_SECRET,
  internalSecret: env.INTERNAL_SECRET,
});

const port = await server.listen(env.SYNC_PORT);
logger.info({ port }, 'sync server listening');

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  try {
    await server.destroy();
    await pool.end();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
