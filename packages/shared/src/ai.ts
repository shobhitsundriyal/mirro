// Browser-safe. The AI facilitator's contract: limits, jobs, and what an AI edit leaves in the doc.
import { z } from 'zod';

import type { BoardObject } from './objects';

/** The kinds that change the board, so that they can be undone. Critique only leaves comments. */
export const AI_EDIT_KINDS = ['cluster', 'diagram', 'summary', 'ideas'] as const;
export const aiEditKindSchema = z.enum(AI_EDIT_KINDS);
export const AI_JOB_KINDS = [...AI_EDIT_KINDS, 'critique'] as const;
export const aiJobKindSchema = z.enum(AI_JOB_KINDS);
export type AiJobKind = z.infer<typeof aiJobKindSchema>;

export const aiJobStatusSchema = z.enum(['queued', 'running', 'succeeded', 'failed']);
export type AiJobStatus = z.infer<typeof aiJobStatusSchema>;

/** Keeps one request well inside the provider's tokens-per-minute limit. */
export const MAX_AI_NOTES = 100;
/** Requests per person in any 24 hours. The provider's daily limit is shared by everyone. */
export const MAX_AI_JOBS_PER_DAY = 10;
/** A job older than this is over, whatever its row says: nothing waits longer. */
export const AI_JOB_MAX_AGE_MS = 15 * 60 * 1000;

/** The BullMQ queue, and all that a queued job carries. The rest is in the ai_jobs row. */
export const AI_QUEUE = 'ai';
export const aiJobDataSchema = z.object({ jobId: z.uuid() });
export type AiJobData = z.infer<typeof aiJobDataSchema>;

/**
 * The notes to group or summarise, or the items to critique. The route refuses more than
 * MAX_AI_NOTES with a clear message.
 */
export const aiNotesBodySchema = z.strictObject({
  objectIds: z.array(z.string().min(1).max(128)).min(1).max(5000),
});
export type AiNotesBody = z.infer<typeof aiNotesBodySchema>;

const REVIEWABLE: ReadonlySet<BoardObject['type']> = new Set([
  'sticky',
  'rect',
  'ellipse',
  'text',
  'frame',
]);
/** Whether a critique can be about this object: one that says something. */
export const isReviewable = (object: Pick<BoardObject, 'type' | 'text'>): boolean =>
  REVIEWABLE.has(object.type) && object.text.trim() !== '';

/** The longest description of a diagram. */
export const MAX_AI_PROMPT_LENGTH = 2000;
/** The longest text to make notes from, typed or dictated: a few minutes of talking. */
export const MAX_AI_SPEECH_LENGTH = 4000;

/** What was typed, and the middle of what its author was looking at, to put the result near. */
const textAtSchema = (maxLength: number) =>
  z.strictObject({
    text: z.string().trim().min(1).max(maxLength),
    at: z.object({ x: z.number(), y: z.number() }),
  });
/** A description to draw. */
export const aiDiagramBodySchema = textAtSchema(MAX_AI_PROMPT_LENGTH);
export type AiDiagramBody = z.infer<typeof aiDiagramBodySchema>;
/** Ideas to turn into notes. */
export const aiIdeasBodySchema = textAtSchema(MAX_AI_SPEECH_LENGTH);
export type AiIdeasBody = z.infer<typeof aiIdeasBodySchema>;

const requesterSchema = z.object({ id: z.string().min(1), name: z.string() });

export const aiJobSchema = z.object({
  id: z.uuid(),
  kind: aiJobKindSchema,
  status: aiJobStatusSchema,
  /** 0 to 100. */
  progress: z.number().int().min(0).max(100),
  /** Written for the user. Set only on a failed job. */
  error: z.string().nullable(),
  requestedBy: requesterSchema.nullable(),
  createdAt: z.string(),
});
export type AiJob = z.infer<typeof aiJobSchema>;

export const aiJobsResponseSchema = z.object({
  /** The board's jobs from the last AI_JOB_MAX_AGE_MS, newest first. */
  jobs: z.array(aiJobSchema),
  /** How many of MAX_AI_JOBS_PER_DAY the caller has used. */
  usedToday: z.number().int().nonnegative(),
});
export type AiJobsResponse = z.infer<typeof aiJobsResponseSchema>;

const placeSchema = z.object({
  x: z.number(),
  y: z.number(),
  parentId: z.string().min(1).nullable(),
});

/**
 * The record of one AI edit, stored as a plain value in the doc's `aiEdits` map under the job's id.
 * It is written in the same transaction as the edit, so every editor can undo it.
 */
export const aiEditSchema = z.object({
  kind: aiEditKindSchema,
  requestedBy: requesterSchema.nullable(),
  /** Epoch milliseconds. */
  createdAt: z.number().int().nonnegative(),
  /** What the AI made, with the text it gave each: a changed text is a person's work. */
  created: z.array(z.object({ id: z.string().min(1), text: z.string() })),
  moved: z.array(z.object({ id: z.string().min(1), before: placeSchema, after: placeSchema })),
  undone: z.boolean(),
});
export type AiEdit = z.infer<typeof aiEditSchema>;
