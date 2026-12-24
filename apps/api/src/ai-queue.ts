import { AI_QUEUE, type AiJobData } from '@mirro/shared';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

/** Longer than this and the request answers that the AI is unavailable. */
const ADD_TIMEOUT_MS = 3000;
const CLOSE_TIMEOUT_MS = 1000;

export interface AiQueue {
  add(jobId: string): Promise<void>;
}

// Redis commands wait for a lost connection to come back, so every call needs its own limit.
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Redis did not answer in ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createAiQueue(connection: Redis, onError: (error: Error) => void) {
  const queue = new Queue<AiJobData>(AI_QUEUE, {
    connection,
    // The ai_jobs row is the record, and a retry is the user's choice.
    defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: true },
  });
  queue.on('error', onError);
  return {
    add: async (jobId: string) => {
      // An add that lands after the timeout is harmless: the worker skips a failed row.
      await within(ADD_TIMEOUT_MS, queue.add('ai', { jobId }, { jobId }));
    },
    close: async () => {
      await within(CLOSE_TIMEOUT_MS, queue.close()).catch(onError);
    },
  };
}
