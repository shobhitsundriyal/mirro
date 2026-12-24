// For the services. Exposed as `@mirro/shared/sync-client`: the caller of sync's internal endpoints.
import type { z } from 'zod';

import type { AiJob } from './ai';
import { errorResponseSchema, type ErrorResponse } from './api';
import {
  aiEditResponseSchema,
  applyResponseSchema,
  objectsResponseSchema,
  saveVersionResponseSchema,
  type AiEditRequest,
  type AiEditResponse,
  type ApplyRequest,
  type ApplyResponse,
  type SaveVersionRequest,
  type SaveVersionResponse,
} from './internal';
import type { BoardObject } from './objects';

export const SYNC_TIMEOUT_MS = 10_000;

export interface SyncClient {
  apply(boardId: string, request: ApplyRequest): Promise<ApplyResponse>;
  listObjects(boardId: string): Promise<BoardObject[]>;
  saveVersion(boardId: string, request: SaveVersionRequest): Promise<SaveVersionResponse>;
  commentsChanged(boardId: string, notifyUserIds: string[]): Promise<void>;
  applyAiEdit(boardId: string, edit: AiEditRequest): Promise<AiEditResponse>;
  aiJobChanged(boardId: string, job: AiJob): Promise<void>;
  accessChanged(userId: string): Promise<void>;
  closeBoard(boardId: string): Promise<void>;
}

export class SyncError extends Error {
  constructor(
    /** Sync's HTTP status, or null when it could not be reached in time. */
    readonly status: number | null,
    message: string,
    readonly issues?: ErrorResponse['error']['issues'],
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function createSyncClient({ url, secret }: { url: string; secret: string }): SyncClient {
  const base = url.replace(/\/+$/, '');

  async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
    let status: number;
    let ok: boolean;
    let text: string;
    try {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${secret}`,
          ...(body !== undefined && { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
      ({ status, ok } = response);
      text = await response.text();
    } catch (error) {
      throw new SyncError(null, 'Sync is unreachable', undefined, { cause: error });
    }

    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      if (ok) throw new SyncError(status, 'Sync sent a response that is not JSON');
    }
    if (ok) return { status, json };

    const failure = errorResponseSchema.safeParse(json);
    // A 400 or 404 without our error shape is not a verdict on the input (e.g. a wrong URL).
    if (!failure.success) throw new SyncError(502, `Sync answered ${status}`);
    throw new SyncError(status, failure.data.error.message, failure.data.error.issues);
  }

  async function read<S extends z.ZodType>(schema: S, response: ReturnType<typeof call>) {
    const { status, json } = await response;
    const result = schema.safeParse(json);
    if (!result.success) {
      throw new SyncError(status, 'Sync sent an unexpected response', undefined, {
        cause: result.error,
      });
    }
    return result.data;
  }

  const boardPath = (boardId: string) => `/internal/boards/${encodeURIComponent(boardId)}`;

  return {
    apply: (boardId, request) =>
      read(applyResponseSchema, call('POST', `${boardPath(boardId)}/apply`, request)),
    listObjects: async (boardId) =>
      (await read(objectsResponseSchema, call('GET', `${boardPath(boardId)}/objects`))).objects,
    saveVersion: (boardId, request) =>
      read(saveVersionResponseSchema, call('POST', `${boardPath(boardId)}/versions`, request)),
    commentsChanged: async (boardId, notifyUserIds) => {
      await call('POST', `${boardPath(boardId)}/comments`, { notifyUserIds });
    },
    applyAiEdit: (boardId, edit) =>
      read(aiEditResponseSchema, call('POST', `${boardPath(boardId)}/aiedits`, edit)),
    aiJobChanged: async (boardId, job) => {
      await call('POST', `${boardPath(boardId)}/aijobs`, { job });
    },
    accessChanged: async (userId) => {
      await call('POST', '/internal/access-changed', { userId });
    },
    closeBoard: async (boardId) => {
      await call('POST', `${boardPath(boardId)}/close`);
    },
  };
}
