// Giving access to an email before it has an account, and what signing up with it then gets.
import { randomUUID } from 'node:crypto';
import {
  authResponseSchema,
  boardSchema,
  errorResponseSchema,
  inviteSchema,
  memberSchema,
  workspaceSchema,
  type Role,
} from '@mirro/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { shape } from './helpers/shape';
import { startStack, type Stack, type TestUser } from './helpers/stack';

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack?.stop();
});

const newEmail = () => `it-${randomUUID()}@example.com`;

const signUp = (email: string) =>
  stack.ok(authResponseSchema, 'POST', '/auth/signup', {
    body: { email, name: 'Invitee', password: 'integration-password' },
  });

const add = (by: TestUser, parent: string, email: string, role: Role) =>
  stack.request('POST', `${parent}/members`, { token: by.token, body: { email, role } });

const invite = (by: TestUser, parent: string, email: string, role: Role) =>
  stack.ok(inviteSchema, 'POST', `${parent}/members`, { token: by.token, body: { email, role } });

const invitesOf = (by: TestUser, parent: string) =>
  stack.ok(z.array(inviteSchema), 'GET', `${parent}/invites`, { token: by.token });

const membersOf = (by: TestUser, parent: string) =>
  stack.ok(z.array(memberSchema), 'GET', `${parent}/members`, { token: by.token });

const boardsOf = (token: string) => stack.ok(z.array(boardSchema), 'GET', '/boards', { token });

const workspacesOf = (token: string) =>
  stack.ok(z.array(workspaceSchema), 'GET', '/workspaces', { token });

const messageOf = (body: unknown) => shape(errorResponseSchema, body).error.message;

async function setup() {
  const owner = await stack.createUser('Owner');
  const boardId = await stack.createBoard(owner);
  const workspaceId = await stack.workspaceOf(owner);
  return {
    owner,
    boardId,
    workspaceId,
    board: `/boards/${boardId}`,
    workspace: `/workspaces/${workspaceId}`,
  };
}

describe('pending invites', () => {
  it('stores an invite for an unknown email, visible to owners only', async () => {
    const { owner, board } = await setup();
    const editor = await stack.createUser('Editor');
    expect((await add(owner, board, editor.email, 'editor')).status).toBe(201);
    const email = newEmail();

    const response = await add(owner, board, email.toUpperCase(), 'commenter');

    expect(response.status).toBe(202);
    const stored = shape(inviteSchema, response.body);
    expect(stored).toMatchObject({ email, role: 'commenter' });
    expect(await invitesOf(owner, board)).toEqual([stored]);
    const denied = await stack.request('GET', `${board}/invites`, { token: editor.token });
    expect(denied.status).toBe(403);
    expect((await membersOf(owner, board)).map((m) => m.email)).not.toContain(email);
  });

  it('turns a board invite into access when that email signs up, in any letter case', async () => {
    const { owner, boardId, board } = await setup();
    const email = newEmail();
    await invite(owner, board, email, 'commenter');

    const { token, user } = await signUp(email.toUpperCase());

    expect(await boardsOf(token)).toMatchObject([{ id: boardId, role: 'commenter' }]);
    expect(await invitesOf(owner, board)).toEqual([]);
    expect(await membersOf(owner, board)).toContainEqual(
      expect.objectContaining({ userId: user.id, role: 'commenter' }),
    );
  });

  it('gives another email nothing', async () => {
    const { owner, board } = await setup();
    const email = newEmail();
    await invite(owner, board, email, 'editor');

    const { token } = await signUp(newEmail());

    expect(await boardsOf(token)).toEqual([]);
    expect(await invitesOf(owner, board)).toMatchObject([{ email }]);
  });

  it('turns a workspace invite into workspace membership', async () => {
    const { owner, boardId, workspaceId, board, workspace } = await setup();
    const email = newEmail();
    await invite(owner, workspace, email, 'viewer');
    expect(await invitesOf(owner, board)).toEqual([]);

    const { token } = await signUp(email);

    expect(await workspacesOf(token)).toContainEqual(
      expect.objectContaining({ id: workspaceId, role: 'viewer', isDefault: false }),
    );
    expect(await boardsOf(token)).toMatchObject([{ id: boardId, role: 'viewer' }]);
    expect(await invitesOf(owner, workspace)).toEqual([]);
  });

  it('claims every invite of an email at once', async () => {
    const first = await setup();
    const second = await setup();
    const email = newEmail();
    await invite(first.owner, first.board, email, 'editor');
    await invite(second.owner, second.board, email, 'viewer');
    await invite(second.owner, second.workspace, email, 'commenter');

    const { token } = await signUp(email);

    const roles = new Map((await boardsOf(token)).map((b) => [b.id, b.role]));
    expect(roles).toEqual(
      new Map([
        [first.boardId, 'editor'],
        [second.boardId, 'viewer'],
      ]),
    );
    expect(await workspacesOf(token)).toContainEqual(
      expect.objectContaining({ id: second.workspaceId, role: 'commenter' }),
    );
  });

  it('refuses a second invite to the same place', async () => {
    const { owner, board, workspace } = await setup();
    const email = newEmail();

    for (const parent of [board, workspace]) {
      await invite(owner, parent, email, 'viewer');
      const again = await add(owner, parent, email, 'editor');

      expect(again.status).toBe(409);
      expect(messageOf(again.body)).toBe('Already invited');
      expect(await invitesOf(owner, parent)).toMatchObject([{ role: 'viewer' }]);
    }
  });

  it('grants nothing after the invite is removed', async () => {
    const { owner, board, workspace } = await setup();
    const email = newEmail();
    for (const parent of [board, workspace]) {
      const { id } = await invite(owner, parent, email, 'editor');
      const removed = await stack.request('DELETE', `${parent}/invites/${id}`, {
        token: owner.token,
      });
      expect(removed.status).toBe(204);
    }

    const { token } = await signUp(email);

    expect(await boardsOf(token)).toEqual([]);
    expect(await workspacesOf(token)).toHaveLength(1);
  });

  it('answers 404 for an invite of another board or workspace', async () => {
    const mine = await setup();
    const theirs = await setup();
    const onBoard = await invite(theirs.owner, theirs.board, newEmail(), 'viewer');
    const onWorkspace = await invite(theirs.owner, theirs.workspace, newEmail(), 'viewer');

    for (const [by, path] of [
      [mine.owner, `${mine.board}/invites/${onBoard.id}`],
      [mine.owner, `${mine.workspace}/invites/${onWorkspace.id}`],
      // A board invite is not a workspace invite, and the other way round.
      [theirs.owner, `${theirs.workspace}/invites/${onBoard.id}`],
      [theirs.owner, `${theirs.board}/invites/${onWorkspace.id}`],
    ] as const) {
      const response = await stack.request('DELETE', path, { token: by.token });

      expect(response.status).toBe(404);
      expect(messageOf(response.body)).toBe('Invite not found');
    }
    expect(await invitesOf(theirs.owner, theirs.board)).toHaveLength(1);
    expect(await invitesOf(theirs.owner, theirs.workspace)).toHaveLength(1);
  });

  it('never leaves an invite behind when it races the signup', async () => {
    const { owner, boardId, board } = await setup();

    for (let i = 0; i < 8; i++) {
      const email = newEmail();
      const [added, { token }] = await Promise.all([
        add(owner, board, email, 'editor'),
        signUp(email),
      ]);

      expect([201, 202]).toContain(added.status);
      expect(await boardsOf(token)).toMatchObject([{ id: boardId, role: 'editor' }]);
      expect(await invitesOf(owner, board)).toEqual([]);
    }
  });
});
