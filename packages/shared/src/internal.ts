// Browser-safe. The RPC contract between the API/worker and the sync service.
import { z } from 'zod';

import { aiEditSchema, aiJobSchema } from './ai';
import { versionLabelSchema } from './api';
import { boardObjectSchema, createObjectInputSchema, updateObjectInputSchema } from './objects';
import { roleSchema } from './roles';

export const boardOpSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create'),
    object: createObjectInputSchema,
    id: z.string().min(1).max(128).optional(),
    createdBy: z.string().min(1),
  }),
  z.object({
    op: z.literal('update'),
    id: z.string().min(1),
    patch: updateObjectInputSchema,
  }),
  z.object({
    op: z.literal('delete'),
    id: z.string().min(1),
  }),
]);
export type BoardOp = z.infer<typeof boardOpSchema>;

export const applyRequestSchema = z.object({
  ops: z.array(boardOpSchema).min(1).max(5000),
  origin: z.string().min(1).max(200),
});
export type ApplyRequest = z.infer<typeof applyRequestSchema>;

/** `applied: false` means the target no longer exists. */
export const applyResponseSchema = z.object({
  results: z.array(z.object({ id: z.string(), applied: z.boolean() })),
});
export type ApplyResponse = z.infer<typeof applyResponseSchema>;

export const objectsResponseSchema = z.object({
  objects: z.array(boardObjectSchema),
});
export type ObjectsResponse = z.infer<typeof objectsResponseSchema>;

/** Sync stores the live document as a version. A null label marks an automatic one. */
export const saveVersionRequestSchema = z.object({
  label: versionLabelSchema.nullable(),
  createdBy: z.uuid().nullable(),
});
export type SaveVersionRequest = z.infer<typeof saveVersionRequestSchema>;

export const saveVersionResponseSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
});
export type SaveVersionResponse = z.infer<typeof saveVersionResponseSchema>;

/** Sync re-checks the role of every open connection that belongs to this user. */
export const accessChangedRequestSchema = z.object({
  userId: z.uuid(),
});
export type AccessChangedRequest = z.infer<typeof accessChangedRequestSchema>;

/** Tells open browsers that a board's comments changed, and some users' notifications. */
export const commentsChangedRequestSchema = z.object({
  notifyUserIds: z.array(z.uuid()).max(1000),
});
export type CommentsChangedRequest = z.infer<typeof commentsChangedRequestSchema>;

/**
 * One AI result, applied in one transaction together with its undo record. An AI edit can only add
 * objects and move existing ones. A moved object that no longer exists is skipped.
 */
export const aiEditRequestSchema = z.object({
  jobId: z.uuid(),
  kind: aiEditSchema.shape.kind,
  requestedBy: aiEditSchema.shape.requestedBy,
  create: z
    .array(z.object({ id: z.string().min(1).max(128), object: createObjectInputSchema }))
    .max(500),
  move: z
    .array(
      z.object({
        id: z.string().min(1),
        x: z.number(),
        y: z.number(),
        parentId: z.string().min(1).nullable(),
      }),
    )
    .max(500),
});
export type AiEditRequest = z.infer<typeof aiEditRequestSchema>;

/** `applied: false` means this job was applied before, so nothing was changed now. */
export const aiEditResponseSchema = z.object({ applied: z.boolean() });
export type AiEditResponse = z.infer<typeof aiEditResponseSchema>;

/** Passed on to every open connection that may edit the board. */
export const aiJobChangedRequestSchema = z.object({ job: aiJobSchema });
export type AiJobChangedRequest = z.infer<typeof aiJobChangedRequestSchema>;

/** Messages sent from sync to the browser over the socket. */
export const statelessMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('role'), role: roleSchema }),
  // These two only say that something changed: the client refetches over REST.
  z.object({ type: z.literal('comments') }),
  z.object({ type: z.literal('notification') }),
  // Progress of an AI job on this board. Sent to editors and owners only.
  z.object({ type: z.literal('ai-job'), job: aiJobSchema }),
]);
export type StatelessMessage = z.infer<typeof statelessMessageSchema>;
