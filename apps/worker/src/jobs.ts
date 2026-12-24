// The ai_jobs row is what people see of a job, so every change to it is also sent to the board.
import { aiJobs, users, type Db } from '@mirro/db';
import { aiJobKindSchema, type AiJob, type AiJobStatus } from '@mirro/shared';
import type { SyncClient } from '@mirro/shared/sync-client';
import { and, eq, inArray } from 'drizzle-orm';

import type { Logger } from './llm';

export interface JobDeps {
  db: Db;
  sync: SyncClient;
  logger: Logger;
}

export interface JobChange {
  status: AiJobStatus;
  progress?: number;
  error?: string;
  result?: unknown;
}

export const GENERIC_FAILURE = 'Something went wrong with the AI request. Please try again.';

export async function readJob(db: Db, jobId: string) {
  const [row] = await db.select().from(aiJobs).where(eq(aiJobs.id, jobId));
  return row;
}

export type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * False if the job was already over (or is gone), so nothing was changed. `alongside` writes what
 * must be stored with the change or not at all, and only if the job was changed.
 */
export async function updateJob(
  { db, sync, logger }: JobDeps,
  jobId: string,
  change: JobChange,
  alongside?: (tx: Transaction) => Promise<void>,
): Promise<boolean> {
  const row = await db.transaction(async (tx) => {
    // Locks the row, so a second run of the job waits here and then finds it over.
    const [updated] = await tx
      .update(aiJobs)
      .set(change)
      .where(and(eq(aiJobs.id, jobId), inArray(aiJobs.status, ['queued', 'running'])))
      .returning();
    if (updated) await alongside?.(tx);
    return updated;
  });
  if (!row) return false;

  const kind = aiJobKindSchema.safeParse(row.kind);
  if (!kind.success) return true;
  try {
    const [user] = row.requestedBy
      ? await db.select({ name: users.name }).from(users).where(eq(users.id, row.requestedBy))
      : [];
    const job: AiJob = {
      id: row.id,
      kind: kind.data,
      status: row.status,
      progress: row.progress,
      error: row.error,
      requestedBy: row.requestedBy ? { id: row.requestedBy, name: user?.name ?? '' } : null,
      createdAt: row.createdAt.toISOString(),
    };
    await sync.aiJobChanged(row.boardId, job);
  } catch (err) {
    logger.warn({ err, jobId }, 'could not tell sync about the job');
  }
  return true;
}
