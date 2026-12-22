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
