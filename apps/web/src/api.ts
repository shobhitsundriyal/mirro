// The REST client. Every response is checked with Zod safeParse before the UI uses it.
import {
  authResponseSchema,
  boardSchema,
  workspaceSchema,
  type AuthResponse,
  type Board,
  type CreateBoardBody,
  type CreateWorkspaceBody,
  type LoginBody,
  type SignupBody,
  type Workspace,
} from '@mirro/shared';
import { z } from 'zod';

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

  joinShareLink: (token: string): Promise<{ boardId: string }> =>
    request(z.object({ boardId: z.uuid() }), `/share-links/${encodeURIComponent(token)}/join`, {
      method: 'POST',
    }),
};
