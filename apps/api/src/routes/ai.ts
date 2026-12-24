// AI requests. The API only records and queues them; the worker does the work.
import { aiJobs, users } from '@mirro/db';
import {
  AI_JOB_KINDS,
  AI_JOB_MAX_AGE_MS,
  aiDiagramBodySchema,
  aiIdeasBodySchema,
  aiJobKindSchema,
  aiJobSchema,
  aiJobsResponseSchema,
  aiNotesBodySchema,
  MAX_AI_JOBS_PER_DAY,
  MAX_AI_NOTES,
  type AiJob,
  type AiJobKind,
} from '@mirro/shared';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { z } from 'zod';
import type { AiQueue } from '../ai-queue.js';
import { HttpError, safeError } from '../errors.js';
import { idParamsSchema } from '../plugins/auth.js';
import type { RouteContext } from './context.js';

const UNAVAILABLE = 'The AI is unavailable right now. Try again soon.';
const tooMany = (noun: 'notes' | 'items') =>
  `The AI works with up to ${MAX_AI_NOTES} ${noun} at a time. Select fewer ${noun}.`;
const DAY_MS = 24 * 60 * 60 * 1000;

// The database clock, which also set created_at.
const newerThan = (ms: number) =>
  gt(aiJobs.createdAt, sql`now() - ${ms} * interval '1 millisecond'`);

/** Each object once, and no more than the model can take. */
function uniqueIds(objectIds: string[], noun: 'notes' | 'items' = 'notes'): string[] {
  const unique = [...new Set(objectIds)];
  if (unique.length > MAX_AI_NOTES) throw new HttpError(400, tooMany(noun));
  return unique;
}

function toAiJob(row: typeof aiJobs.$inferSelect, name: string | null): AiJob {
  return {
    id: row.id,
    // Every query and insert here is limited to the kinds in AI_JOB_KINDS.
    kind: row.kind as AiJobKind,
    status: row.status,
    progress: row.progress,
    error: row.error,
    requestedBy: row.requestedBy === null ? null : { id: row.requestedBy, name: name ?? '' },
    createdAt: row.createdAt.toISOString(),
  };
}

export const aiRoutes: FastifyPluginAsyncZod<RouteContext & { aiQueue: AiQueue }> = async (
  app,
  { db, sync, auth, aiQueue },
) => {
  app.addHook('onRequest', auth.authenticate);

  const usedToday = (from: Pick<typeof db, '$count'>, userId: string) =>
    from.$count(aiJobs, and(eq(aiJobs.requestedBy, userId), newerThan(DAY_MS)));

  /** A failure is only logged: browsers also read the jobs over REST. */
  async function tell(boardId: string, job: AiJob, log: FastifyBaseLogger) {
    try {
      await sync.aiJobChanged(boardId, job);
    } catch (error) {
      log.error({ error: safeError(error), boardId }, 'could not tell sync about an AI job');
    }
  }

  /** Records the job under the caller's limits, then queues it. Every kind goes through here. */
  async function startJob(
    kind: AiJobKind,
    boardId: string,
    userId: string,
    input: unknown,
    log: FastifyBaseLogger,
  ): Promise<AiJob> {
    const { row, name } = await db.transaction(async (tx) => {
      // Locked so that parallel requests cannot go over the limits.
      const [caller] = await tx
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, userId))
        .for('no key update');
      if (!caller) throw new HttpError(401, 'Authentication required');

      if ((await usedToday(tx, userId)) >= MAX_AI_JOBS_PER_DAY) {
        throw new HttpError(
          429,
          `You have used your ${MAX_AI_JOBS_PER_DAY} AI requests for today. Try again tomorrow.`,
        );
      }
      const running = await tx.$count(
        aiJobs,
        and(
          eq(aiJobs.requestedBy, userId),
          inArray(aiJobs.status, ['queued', 'running']),
          newerThan(AI_JOB_MAX_AGE_MS),
        ),
      );
      if (running > 0) throw new HttpError(409, 'Your last AI request is still running.');

      const [inserted] = await tx
        .insert(aiJobs)
        .values({ boardId, kind, input, requestedBy: userId })
        .returning();
      return { row: inserted!, name: caller.name };
    });

    const job = toAiJob(row, name);
    // Told before queueing, so this cannot arrive after the worker's own news and undo it.
    await tell(boardId, job, log);
    try {
      await aiQueue.add(job.id);
    } catch (error) {
      log.error({ error: safeError(error), jobId: job.id }, 'could not queue an AI job');
      await db
        .update(aiJobs)
        .set({ status: 'failed', error: UNAVAILABLE })
        .where(eq(aiJobs.id, job.id));
      await tell(boardId, { ...job, status: 'failed', error: UNAVAILABLE }, log);
      throw new HttpError(503, UNAVAILABLE, undefined, 'ai_unavailable');
    }
    return job;
  }

  const jobRoute = <S extends z.ZodType>(body: S) => ({
    preHandler: auth.requireBoardRole('editor'),
    schema: { params: idParamsSchema, body, response: { 202: aiJobSchema } },
  });
  const { cluster, diagram, summary, critique, ideas } = aiJobKindSchema.enum;

  app.post('/boards/:id/ai/cluster', jobRoute(aiNotesBodySchema), async (request, reply) => {
    const objectIds = uniqueIds(request.body.objectIds);
    if (objectIds.length < 2) throw new HttpError(400, 'Select at least 2 notes to group');
    const { params, userId, log } = request;
    return reply.code(202).send(await startJob(cluster, params.id, userId, { objectIds }, log));
  });

  app.post('/boards/:id/ai/summary', jobRoute(aiNotesBodySchema), async (request, reply) => {
    const objectIds = uniqueIds(request.body.objectIds);
    const { params, userId, log } = request;
    return reply.code(202).send(await startJob(summary, params.id, userId, { objectIds }, log));
  });

  app.post('/boards/:id/ai/critique', jobRoute(aiNotesBodySchema), async (request, reply) => {
    const objectIds = uniqueIds(request.body.objectIds, 'items');
    const { params, userId, log } = request;
    return reply.code(202).send(await startJob(critique, params.id, userId, { objectIds }, log));
  });

  app.post('/boards/:id/ai/diagram', jobRoute(aiDiagramBodySchema), async (request, reply) => {
    const { params, userId, body, log } = request;
    return reply.code(202).send(await startJob(diagram, params.id, userId, body, log));
  });

  app.post('/boards/:id/ai/ideas', jobRoute(aiIdeasBodySchema), async (request, reply) => {
    const { params, userId, body, log } = request;
    return reply.code(202).send(await startJob(ideas, params.id, userId, body, log));
  });

  app.get(
    '/boards/:id/ai/jobs',
    {
      preHandler: auth.requireBoardRole('editor'),
      schema: { params: idParamsSchema, response: { 200: aiJobsResponseSchema } },
    },
    async (request) => {
      const [rows, used] = await Promise.all([
        db
          .select({ job: aiJobs, name: users.name })
          .from(aiJobs)
          .leftJoin(users, eq(users.id, aiJobs.requestedBy))
          .where(
            and(
              eq(aiJobs.boardId, request.params.id),
              inArray(aiJobs.kind, [...AI_JOB_KINDS]),
              newerThan(AI_JOB_MAX_AGE_MS),
            ),
          )
          .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id)),
        usedToday(db, request.userId),
      ]);
      return { jobs: rows.map(({ job, name }) => toAiJob(job, name)), usedToday: used };
    },
  );
};
