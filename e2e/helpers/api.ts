// The REST API as the tests use it, to set boards up and to see what the server holds.
import {
  evalSessionSchema,
  objectsResponseSchema,
  userSchema,
  type BoardObject,
  type CreateObjectInput,
  type Role,
  type User,
} from '@mirro/shared';
import { z } from 'zod';

import { settings } from '../settings';

const createdSchema = z.object({ id: z.string() });

export function request(method: string, path: string, token?: string, body?: unknown) {
  return fetch(`${settings.apiUrl}/api${path}`, {
    method,
    headers: {
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
}

async function ok<S extends z.ZodType>(
  schema: S,
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<z.output<S>> {
  const response = await request(method, path, token, body);
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status} ${await response.text()}`);
  }
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new Error(`${method} ${path}: unexpected response`);
  return parsed.data;
}

export interface SignedIn {
  token: string;
  user: User;
}

export const signedIn = async (token: string): Promise<SignedIn> => ({
  token,
  user: await ok(userSchema, 'GET', '/auth/me', token),
});

export interface TestBoard {
  id: string;
  tokens: Record<Role, string>;
}

/** A new board with a user for every role, from the eval hooks. */
export async function createSession(): Promise<TestBoard> {
  const session = await ok(evalSessionSchema, 'POST', '/eval/session');
  return {
    id: session.board_id,
    tokens: {
      owner: session.owner_token,
      editor: session.editor_token,
      commenter: session.commenter_token,
      viewer: session.viewer_token,
    },
  };
}

export async function deleteBoard(boardId: string, token: string): Promise<void> {
  const response = await request('DELETE', `/boards/${boardId}`, token);
  if (!response.ok) throw new Error(`Could not delete board ${boardId}: ${response.status}`);
}

export async function objects(board: TestBoard): Promise<BoardObject[]> {
  const path = `/boards/${board.id}/objects`;
  return (await ok(objectsResponseSchema, 'GET', path, board.tokens.owner)).objects;
}

export async function createObject(board: TestBoard, input: CreateObjectInput): Promise<string> {
  const path = `/boards/${board.id}/objects`;
  return (await ok(createdSchema, 'POST', path, board.tokens.owner, input)).id;
}

/** A note with its centre at the given point. */
export const note = (text: string, x: number, y: number): CreateObjectInput => ({
  type: 'sticky',
  x: x - 100,
  y: y - 80,
  w: 200,
  h: 160,
  text,
});
