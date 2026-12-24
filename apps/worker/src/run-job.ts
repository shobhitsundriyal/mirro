// One AI job from start to finish. It knows nothing about the queue.
import { comments, getBoardRole, users } from '@mirro/db';
import {
  AI_JOB_MAX_AGE_MS,
  aiJobKindSchema,
  canEdit,
  type AiEditRequest,
  type AiJobKind,
} from '@mirro/shared';
import { SyncError } from '@mirro/shared/sync-client';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { ask, type Models } from './ask';
import { GENERIC_FAILURE, readJob, updateJob, type JobDeps } from './jobs';
import { JobFailure, KINDS, type AiComment, type Kind } from './kinds';
import { LLMError, type LLMProvider } from './llm';

export interface RunJobDeps extends JobDeps {
  provider: LLMProvider;
  models: Models;
  now?: () => number;
}

export type RunJobResult =
  { status: 'done' } | { status: 'rate_limited'; retryAfterMs: number; createdAt: Date };

const NO_ACCESS = 'You can no longer edit this board.';
const TOO_OLD = 'The AI took too long to get to this. Nothing was changed. Please try again.';
const LLM_FAILURES = {
  not_configured: 'The AI is not set up on this server.',
  failed: 'The AI service is not responding. Nothing was changed. Please try again soon.',
};
const APPLY_BACKOFF_MS = [500, 1000, 2000];

/** Trying again is safe: sync applies a job only once. */
async function apply({ sync }: RunJobDeps, boardId: string, edit: AiEditRequest) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sync.applyAiEdit(boardId, edit);
    } catch (error) {
      const passing = error instanceof SyncError && (error.status === null || error.status >= 500);
      const wait = APPLY_BACKOFF_MS[attempt];
      if (!passing || wait === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/** Comments are stored with the job's success, so that a job run twice never posts twice. */
async function post(
  deps: RunJobDeps,
  jobId: string,
  boardId: string,
  { comments: made, result }: { comments: AiComment[]; result: Record<string, number> },
) {
  const done = { status: 'succeeded', progress: 100, result } as const;
  const posted = await updateJob(deps, jobId, done, async (tx) => {
    await tx.insert(comments).values(
      made.map((comment, i) => ({
        ...comment,
        boardId,
        isAi: true,
        // A millisecond apart, so that the most important is listed first.
        createdAt: sql`now() + ${i} * interval '1 millisecond'`,
      })),
    );
  });
  if (!posted) return;
  try {
    await deps.sync.commentsChanged(boardId, []);
  } catch (err) {
    // The comments are stored, and browsers see them when they next fetch.
    deps.logger.warn({ err, jobId }, 'could not tell sync about the comments');
  }
}

/** What every kind of job goes through around its own part. */
async function perform(
  deps: RunJobDeps,
  job: NonNullable<Awaited<ReturnType<typeof readJob>>>,
  kind: AiJobKind,
) {
  const { db, sync } = deps;
  const { id: jobId, boardId, requestedBy } = job;

  async function requireEditor() {
    const role = requestedBy && (await getBoardRole(db, requestedBy, boardId));
    if (!requestedBy || !role || !canEdit(role)) throw new JobFailure(NO_ACCESS);
    return requestedBy;
  }
  const running = (progress: number) => updateJob(deps, jobId, { status: 'running', progress });
  const readBoard = () => sync.listObjects(boardId);

  const userId = await requireEditor();
  // Stops here if the job ended meanwhile.
  if (!(await running(10))) return;

  const build = await KINDS[kind].run({
    input: job.input,
    readBoard,
    commentedIds: async () => {
      const rows = await db
        .select({ objectId: comments.objectId })
        .from(comments)
        .where(
          and(
            eq(comments.boardId, boardId),
            isNull(comments.parentId),
            eq(comments.isAi, true),
            eq(comments.resolved, false),
          ),
        );
      return new Set(rows.flatMap((row) => row.objectId ?? []));
    },
    ask: async (request, check) => {
      await running(30);
      const answer = await ask(deps, request, check);
      await running(80);
      return answer;
    },
  });
  const plan = build(await readBoard());

  await requireEditor();
  if ('comments' in plan) return post(deps, jobId, boardId, plan);
  const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  await apply(deps, boardId, {
    jobId,
    kind: plan.kind,
    requestedBy: { id: userId, name: user?.name ?? '' },
    create: plan.create,
    move: plan.move,
  });
  await updateJob(deps, jobId, { status: 'succeeded', progress: 100, result: plan.result });
}

export async function runJob(deps: RunJobDeps, jobId: string): Promise<RunJobResult> {
  const done = { status: 'done' } as const;
  const job = await readJob(deps.db, jobId);
  if (!job || job.status === 'succeeded' || job.status === 'failed') return done;

  const fail = (error: string) => updateJob(deps, jobId, { status: 'failed', error });
  let failures: Kind['failures'] | undefined;
  try {
    if ((deps.now ?? Date.now)() - job.createdAt.getTime() > AI_JOB_MAX_AGE_MS) {
      throw new JobFailure(TOO_OLD);
    }
    const kind = aiJobKindSchema.safeParse(job.kind);
    if (!kind.success) throw new Error(`No action for ${job.kind}`);
    failures = KINDS[kind.data].failures;
    await perform(deps, job, kind.data);
  } catch (error) {
    if (error instanceof LLMError && error.kind === 'rate_limited') {
      return { status: 'rate_limited', retryAfterMs: error.retryAfterMs, createdAt: job.createdAt };
    }
    if (error instanceof LLMError && error.kind !== 'rate_limited') {
      // Only a kind's own run asks the model, so its messages are set by then.
      await fail({ ...failures!, ...LLM_FAILURES }[error.kind]);
    } else if (error instanceof JobFailure) {
      await fail(error.message);
    } else {
      deps.logger.error({ err: error, jobId }, 'AI job failed unexpectedly');
      await fail(GENERIC_FAILURE);
    }
  }
  return done;
}
