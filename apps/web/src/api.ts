// The REST client. Every response is checked with Zod safeParse before the UI uses it.
import {
  aiJobSchema,
  authResponseSchema,
  boardSchema,
  commentSchema,
  inviteSchema,
  memberSchema,
  notificationsResponseSchema,
  objectsResponseSchema,
  shareLinkSchema,
  versionSchema,
  workspaceSchema,
  type AddMemberBody,
  type AiDiagramBody,
  type AiIdeasBody,
  type AiJob,
  type AiJobsResponse,
  type AuthResponse,
  type Board,
  type Comment,
  type CreateBoardBody,
  type CreateReplyBody,
  type CreateThreadBody,
  type NotificationsResponse,
  type CreateVersionBody,
  type ObjectsResponse,
  type CreateWorkspaceBody,
  type Invite,
  type LoginBody,
  type Member,
  type Role,
  type ShareLink,
  type ShareLinkRole,
  type SignupBody,
  type Version,
  type Workspace,
} from '@mirro/shared';
import { z } from 'zod';

import { jobListSchema } from './board/ai-jobs';
import { env } from './env';
import { clearSession, getToken } from './session';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Where access is given: one board, or a whole workspace. */
export interface Scope {
  kind: 'board' | 'workspace';
  id: string;
}

const scopePath = ({ kind, id }: Scope) => `/${kind}s/${id}`;

const errorBodySchema = z.object({ error: z.object({ message: z.string() }) });

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}

async function request<S extends z.ZodType>(
  schema: S,
  path: string,
  { method = 'GET', body }: RequestOptions = {},
): Promise<z.output<S>> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response: Response;
  try {
    response = await fetch(`${env.VITE_API_URL}/api${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection.');
  }

  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // The server rejected our token, so sign out. Skipped if the user has signed in again
    // since this request was sent, and for the auth routes, where 401 means bad credentials.
    if (response.status === 401 && token && token === getToken() && !path.startsWith('/auth/')) {
      clearSession();
    }
    const parsed = errorBodySchema.safeParse(json);
    throw new ApiError(
      response.status,
      parsed.success ? parsed.data.error.message : `Request failed (${response.status})`,
    );
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new ApiError(response.status, 'Unexpected response from the server');
  return parsed.data;
}

export const api = {
  login: (body: LoginBody): Promise<AuthResponse> =>
    request(authResponseSchema, '/auth/login', { method: 'POST', body }),

  signup: (body: SignupBody): Promise<AuthResponse> =>
    request(authResponseSchema, '/auth/signup', { method: 'POST', body }),

  workspaces: (): Promise<Workspace[]> => request(z.array(workspaceSchema), '/workspaces'),

  createWorkspace: (body: CreateWorkspaceBody): Promise<Workspace> =>
    request(workspaceSchema, '/workspaces', { method: 'POST', body }),

  boards: (workspaceId?: string): Promise<Board[]> =>
    request(
      z.array(boardSchema),
      workspaceId ? `/boards?workspaceId=${encodeURIComponent(workspaceId)}` : '/boards',
    ),

  board: (boardId: string): Promise<Board> => request(boardSchema, `/boards/${boardId}`),

  createBoard: (body: CreateBoardBody): Promise<Board> =>
    request(boardSchema, '/boards', { method: 'POST', body }),

  deleteBoard: (boardId: string): Promise<null> =>
    request(z.null(), `/boards/${boardId}`, { method: 'DELETE' }),

  members: (scope: Scope): Promise<Member[]> =>
    request(z.array(memberSchema), `${scopePath(scope)}/members`),

  // An invite comes back instead of a member when the email has no account yet.
  addMember: (scope: Scope, body: AddMemberBody): Promise<Member | Invite> =>
    request(z.union([memberSchema, inviteSchema]), `${scopePath(scope)}/members`, {
      method: 'POST',
      body,
    }),

  updateMember: (scope: Scope, userId: string, role: Role): Promise<Member> =>
    request(memberSchema, `${scopePath(scope)}/members/${userId}`, {
      method: 'PATCH',
      body: { role },
    }),

  // A 204 has no body, which `request` reads as null.
  removeMember: (scope: Scope, userId: string): Promise<null> =>
    request(z.null(), `${scopePath(scope)}/members/${userId}`, { method: 'DELETE' }),

  invites: (scope: Scope): Promise<Invite[]> =>
    request(z.array(inviteSchema), `${scopePath(scope)}/invites`),

  removeInvite: (scope: Scope, inviteId: string): Promise<null> =>
    request(z.null(), `${scopePath(scope)}/invites/${inviteId}`, { method: 'DELETE' }),

  shareLinks: (boardId: string): Promise<ShareLink[]> =>
    request(z.array(shareLinkSchema), `/boards/${boardId}/share-links`),

  createShareLink: (boardId: string, role: ShareLinkRole): Promise<ShareLink> =>
    request(shareLinkSchema, `/boards/${boardId}/share-links`, { method: 'POST', body: { role } }),

  revokeShareLink: (boardId: string, token: string): Promise<null> =>
    request(z.null(), `/boards/${boardId}/share-links/${encodeURIComponent(token)}`, {
      method: 'DELETE',
    }),

  versions: (boardId: string): Promise<Version[]> =>
    request(z.array(versionSchema), `/boards/${boardId}/versions`),

  saveVersion: (boardId: string, body: CreateVersionBody): Promise<Version> =>
    request(versionSchema, `/boards/${boardId}/versions`, { method: 'POST', body }),

  versionObjects: (boardId: string, versionId: string): Promise<ObjectsResponse> =>
    request(objectsResponseSchema, `/boards/${boardId}/versions/${versionId}/objects`),

  groupNotes: (boardId: string, objectIds: string[]): Promise<AiJob> =>
    request(aiJobSchema, `/boards/${boardId}/ai/cluster`, { method: 'POST', body: { objectIds } }),

  makeDiagram: (boardId: string, body: AiDiagramBody): Promise<AiJob> =>
    request(aiJobSchema, `/boards/${boardId}/ai/diagram`, { method: 'POST', body }),

  makeNotes: (boardId: string, body: AiIdeasBody): Promise<AiJob> =>
    request(aiJobSchema, `/boards/${boardId}/ai/ideas`, { method: 'POST', body }),

  summarise: (boardId: string, objectIds: string[]): Promise<AiJob> =>
    request(aiJobSchema, `/boards/${boardId}/ai/summary`, { method: 'POST', body: { objectIds } }),

  critique: (boardId: string, objectIds: string[]): Promise<AiJob> =>
    request(aiJobSchema, `/boards/${boardId}/ai/critique`, {
      method: 'POST',
      body: { objectIds },
    }),

  aiJobs: (boardId: string): Promise<AiJobsResponse> =>
    request(jobListSchema, `/boards/${boardId}/ai/jobs`),

  comments: (boardId: string): Promise<Comment[]> =>
    request(z.array(commentSchema), `/boards/${boardId}/comments`),

  createThread: (boardId: string, body: CreateThreadBody): Promise<Comment> =>
    request(commentSchema, `/boards/${boardId}/comments`, { method: 'POST', body }),

  reply: (boardId: string, body: CreateReplyBody): Promise<Comment> =>
    request(commentSchema, `/boards/${boardId}/comments`, { method: 'POST', body }),

  resolveComment: (boardId: string, commentId: string, resolved: boolean): Promise<Comment> =>
    request(commentSchema, `/boards/${boardId}/comments/${commentId}`, {
      method: 'PATCH',
      body: { resolved },
    }),

  deleteComment: (boardId: string, commentId: string): Promise<null> =>
    request(z.null(), `/boards/${boardId}/comments/${commentId}`, { method: 'DELETE' }),

  notifications: (): Promise<NotificationsResponse> =>
    request(notificationsResponseSchema, '/notifications'),

  /** Without ids, all of them. */
  markNotificationsRead: (ids?: string[]): Promise<null> =>
    request(z.null(), '/notifications/read', { method: 'POST', body: ids ? { ids } : {} }),

  joinShareLink: (token: string): Promise<{ boardId: string }> =>
    request(z.object({ boardId: z.uuid() }), `/share-links/${encodeURIComponent(token)}/join`, {
      method: 'POST',
    }),
};
