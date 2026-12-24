// The queue around runJob: one job at a time, and waiting out the provider's rate limit.
import { AI_JOB_MAX_AGE_MS, AI_QUEUE, aiJobDataSchema } from '@mirro/shared';
import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';

import { GENERIC_FAILURE, updateJob } from './jobs';
import { runJob, type RunJobDeps } from './run-job';

/** A longer wait than this is not worth keeping the user waiting for. */
const MAX_WAIT_MS = 5 * 60 * 1000;
const MIN_WAIT_MS = 100;
const LIMIT_REACHED =
  "The AI's shared limit is reached for now. Nothing was changed. Please try again later.";

export interface AiWorkerOptions extends RunJobDeps {
  /** Needs maxRetriesPerRequest: null. */
  connection: Redis;
  queueName?: string;
}

export function createAiWorker({ connection, queueName = AI_QUEUE, ...deps }: AiWorkerOptions) {
  const { logger } = deps;

  async function handle(job: Job) {
    const data = aiJobDataSchema.safeParse(job.data);
    if (!data.success) {
      logger.error({ queueJobId: job.id }, 'job data is not valid');
      return;
    }
    const { jobId } = data.data;
    const outcome = await runJob(deps, jobId);
    if (outcome.status === 'done') return;

    const wait = Math.max(outcome.retryAfterMs, MIN_WAIT_MS);
    const age = (deps.now ?? Date.now)() - outcome.createdAt.getTime();
    if (wait > MAX_WAIT_MS || age > AI_JOB_MAX_AGE_MS - wait) {
      await updateJob(deps, jobId, { status: 'failed', error: LIMIT_REACHED });
      return;
    }
    await updateJob(deps, jobId, { status: 'queued', progress: 0 });
    logger.info({ jobId, waitMs: wait }, 'rate limited, the job waits');
    // The limit is shared, so the whole queue waits. This does not use up the job's attempt.
    await worker.rateLimit(wait);
    throw Worker.RateLimitError();
  }

  const worker: Worker = new Worker(queueName, handle, {
    connection,
    concurrency: 1,
    limiter: { max: 10, duration: 60_000 },
  });

  worker.on('ready', () => logger.info({ queue: queueName }, 'worker ready'));
  worker.on('error', (err) => logger.error({ err }, 'worker error'));
  // Also how BullMQ reports a job that stalled too often, without running it again.
  worker.on('failed', (job, err) => {
    logger.error({ queueJobId: job?.id, err }, 'job failed');
    const data = aiJobDataSchema.safeParse(job?.data);
    if (!data.success) return;
    updateJob(deps, data.data.jobId, { status: 'failed', error: GENERIC_FAILURE }).catch(
      (error: unknown) => logger.error({ err: error }, 'could not mark the job failed'),
    );
  });

  return worker;
}
