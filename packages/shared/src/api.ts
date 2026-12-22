// Browser-safe. The REST contract between the web app and the API.
import { z } from 'zod';

import { roleSchema } from './roles';

// Normalise before validating, so the stored and compared form is always the same.
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const nameSchema = z.string().trim().min(1).max(80);
export const titleSchema = z.string().trim().min(1).max(200);

export const signupBodySchema = z.object({
  email: emailSchema,
  name: nameSchema,
  password: z.string().min(8).max(128),
});
export type SignupBody = z.infer<typeof signupBodySchema>;

export const loginBodySchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginBody = z.infer<typeof loginBodySchema>;

export const userSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  name: z.string(),
});
export type User = z.infer<typeof userSchema>;

export const authResponseSchema = z.object({
  token: z.string().min(1),
  user: userSchema,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

/** Keeps one workspace from growing without end. */
export const MAX_BOARDS_PER_WORKSPACE = 5;
/** How many workspaces a person may own on top of the default one made at signup. */
export const MAX_EXTRA_WORKSPACES = 3;
/**
 * People in one workspace besides its creator. Counts everyone with access to the workspace or
 * to any of its boards, plus invited emails that have not signed up yet, each person once.
 */
export const MAX_WORKSPACE_MEMBERS = 20;

export const workspaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: roleSchema,
  // The workspace made at signup. Workspaces can't be deleted or change owner, so it is stable.
  isDefault: z.boolean(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const createWorkspaceBodySchema = z.object({ name: nameSchema });
export type CreateWorkspaceBody = z.infer<typeof createWorkspaceBodySchema>;

export const boardSchema = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  title: z.string(),
  role: roleSchema,
  createdAt: z.string(),
});
export type Board = z.infer<typeof boardSchema>;

export const createBoardBodySchema = z.object({
  workspaceId: z.uuid(),
  title: titleSchema,
});
export type CreateBoardBody = z.infer<typeof createBoardBodySchema>;

export const updateBoardBodySchema = z.object({ title: titleSchema });
export type UpdateBoardBody = z.infer<typeof updateBoardBodySchema>;

export const memberSchema = z.object({
  userId: z.uuid(),
  email: z.string(),
  name: z.string(),
  role: roleSchema,
});
export type Member = z.infer<typeof memberSchema>;

export const addMemberBodySchema = z.object({
  email: emailSchema,
  role: roleSchema,
});
export type AddMemberBody = z.infer<typeof addMemberBodySchema>;

/** An email that was given access before it had an account. Signing up with it grants the role. */
export const inviteSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: roleSchema,
  createdAt: z.string(),
});
export type Invite = z.infer<typeof inviteSchema>;

export const updateMemberBodySchema = z.object({ role: roleSchema });
export type UpdateMemberBody = z.infer<typeof updateMemberBodySchema>;

/** A share link can never grant ownership. */
export const shareLinkRoleSchema = roleSchema.exclude(['owner']);
export type ShareLinkRole = z.infer<typeof shareLinkRoleSchema>;

export const createShareLinkBodySchema = z.object({
  role: shareLinkRoleSchema,
  expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type CreateShareLinkBody = z.infer<typeof createShareLinkBodySchema>;

export const shareLinkSchema = z.object({
  token: z.string().min(1),
  role: roleSchema,
  expiresAt: z.string().nullable(),
  revoked: z.boolean(),
  createdAt: z.string(),
});
export type ShareLink = z.infer<typeof shareLinkSchema>;

export const joinResponseSchema = z.object({
  boardId: z.uuid(),
  role: roleSchema,
});
export type JoinResponse = z.infer<typeof joinResponseSchema>;

export const versionSchema = z.object({
  id: z.uuid(),
  /** Null for automatic versions, as is createdBy. */
  label: z.string().nullable(),
  createdBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  createdAt: z.string(),
});
export type Version = z.infer<typeof versionSchema>;

export const versionLabelSchema = z.string().trim().min(1).max(100);

export const createVersionBodySchema = z.object({ label: versionLabelSchema });
export type CreateVersionBody = z.infer<typeof createVersionBodySchema>;

const authorSchema = z.object({ id: z.uuid(), name: z.string() });

export const commentSchema = z.object({
  id: z.uuid(),
  boardId: z.uuid(),
  /** The object it is pinned to, with x and y as the fallback. Replies carry no pin. */
  objectId: z.string().nullable(),
  x: z.number().nullable(),
  y: z.number().nullable(),
  /** Null for the comment that starts a thread. */
  parentId: z.uuid().nullable(),
  /** Null for AI comments and deleted users. */
  author: authorSchema.nullable(),
  isAi: z.boolean(),
  body: z.string(),
  resolved: z.boolean(),
  mentions: z.array(authorSchema),
  createdAt: z.string(),
});
export type Comment = z.infer<typeof commentSchema>;

const newCommentFields = {
  body: z.string().trim().min(1).max(2000),
  /** Ids of the mentioned users. Those without access to the board are ignored. */
  mentions: z.array(z.uuid()).max(20).optional(),
};
export const createThreadBodySchema = z.strictObject({
  ...newCommentFields,
  x: z.number(),
  y: z.number(),
  objectId: z.string().min(1).max(128).optional(),
});
export type CreateThreadBody = z.infer<typeof createThreadBodySchema>;

export const createReplyBodySchema = z.strictObject({ ...newCommentFields, parentId: z.uuid() });
export type CreateReplyBody = z.infer<typeof createReplyBodySchema>;

/** Either a new thread or a reply. Strict, so that a mix of the two is rejected. */
export const createCommentBodySchema = z.union([createThreadBodySchema, createReplyBodySchema]);
export type CreateCommentBody = z.infer<typeof createCommentBodySchema>;

export const updateCommentBodySchema = z.object({ resolved: z.boolean() });
export type UpdateCommentBody = z.infer<typeof updateCommentBodySchema>;

export const EXCERPT_MAX_LENGTH = 140;

export const notificationPayloadSchema = z.object({
  boardId: z.uuid(),
  boardTitle: z.string(),
  commentId: z.uuid(),
  /** The id of the thread's first comment. */
  threadId: z.uuid(),
  authorName: z.string(),
  excerpt: z.string().max(EXCERPT_MAX_LENGTH),
});
export type NotificationPayload = z.infer<typeof notificationPayloadSchema>;

export const notificationSchema = z.object({
  id: z.uuid(),
  kind: z.literal('mention'),
  payload: notificationPayloadSchema,
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof notificationSchema>;

export const notificationsResponseSchema = z.object({
  notifications: z.array(notificationSchema),
  unread: z.number().int().nonnegative(),
});
export type NotificationsResponse = z.infer<typeof notificationsResponseSchema>;

/** No ids means all. Strict, so that a misspelt field does not mark everything. */
export const markReadBodySchema = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(100).optional(),
});
export type MarkReadBody = z.infer<typeof markReadBodySchema>;

export const evalSessionSchema = z.object({
  board_id: z.uuid(),
  owner_token: z.string().min(1),
  editor_token: z.string().min(1),
  commenter_token: z.string().min(1),
  viewer_token: z.string().min(1),
});
export type EvalSession = z.infer<typeof evalSessionSchema>;

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    issues: z
      .array(
        z.object({
          path: z.array(z.union([z.string(), z.number()])),
          message: z.string(),
        }),
      )
      .optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
