import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { env } from './env.js';

const logger = pino({
  level: env.LOG_LEVEL,
  ...(env.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
});

// BullMQ needs maxRetriesPerRequest: null on its blocking connection.
const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
connection.on('error', (err: Error) => logger.error({ err }, 'redis connection error'));

const worker = new Worker(
  'ai',
  async (job: Job) => {
    throw new Error(
      `No AI job kinds are implemented yet (received "${job.name}"). They arrive in S4.`,
    );
  },
  { connection },
);

worker.on('ready', () => logger.info({ queue: 'ai' }, 'worker ready'));
worker.on('failed', (job, err) =>
  logger.error({ jobId: job?.id, jobName: job?.name, err }, 'job failed'),
);
worker.on('error', (err) => logger.error({ err }, 'worker error'));

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  try {
    await worker.close();
    connection.disconnect();
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
