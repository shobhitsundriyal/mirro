// Browser-safe. The RPC contract between the API/worker and the sync service.
import { z } from 'zod';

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

/** Messages sent from sync to the browser over the socket. */
export const statelessMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('role'), role: roleSchema }),
  // These two only say that something changed: the client refetches over REST.
  z.object({ type: z.literal('comments') }),
  z.object({ type: z.literal('notification') }),
]);
export type StatelessMessage = z.infer<typeof statelessMessageSchema>;
