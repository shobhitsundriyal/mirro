// How many boards and people a workspace holds, and how many workspaces a person owns.
import { randomUUID } from 'node:crypto';
import {
  boardSchema,
  errorResponseSchema,
  inviteSchema,
  MAX_BOARDS_PER_WORKSPACE,
  MAX_EXTRA_WORKSPACES,
  MAX_WORKSPACE_MEMBERS,
  memberSchema,
  shareLinkSchema,
  workspaceSchema,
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

const newBoard = (user: TestUser, workspaceId: string) =>
  stack.request('POST', '/boards', { token: user.token, body: { workspaceId, title: 'Board' } });

const newWorkspace = (user: TestUser) =>
  stack.request('POST', '/workspaces', { token: user.token, body: { name: 'Extra' } });

const messageOf = (body: unknown) => shape(errorResponseSchema, body).error.message;

const statuses = (responses: { status: number }[]) => responses.map((r) => r.status).sort();

const expected = (created: number, refused: number) => [
  ...Array<number>(created).fill(201),
  ...Array<number>(refused).fill(409),
];

async function fill(user: TestUser, workspaceId: string) {
  for (let i = 0; i < MAX_BOARDS_PER_WORKSPACE; i++) {
    expect((await newBoard(user, workspaceId)).status).toBe(201);
  }
}

const boardsIn = (user: TestUser, workspaceId: string) =>
  stack.ok(z.array(boardSchema), 'GET', `/boards?workspaceId=${workspaceId}`, {
    token: user.token,
  });

const workspacesOf = (user: TestUser) =>
  stack.ok(z.array(workspaceSchema), 'GET', '/workspaces', { token: user.token });

describe('boards per workspace', () => {
  it('allows 5 boards and refuses the 6th', async () => {
    const owner = await stack.createUser();
    const workspaceId = await stack.workspaceOf(owner);
    await fill(owner, workspaceId);

    const sixth = await newBoard(owner, workspaceId);

    expect(sixth.status).toBe(409);
    expect(messageOf(sixth.body)).toBe('A workspace can have at most 5 boards');
    expect(await boardsIn(owner, workspaceId)).toHaveLength(5);
  });

  it('frees a place when a board is deleted', async () => {
    const owner = await stack.createUser();
    const workspaceId = await stack.workspaceOf(owner);
    await fill(owner, workspaceId);
    const [board] = await boardsIn(owner, workspaceId);

    const removed = await stack.request('DELETE', `/boards/${board!.id}`, { token: owner.token });

    expect(removed.status).toBe(204);
    expect((await newBoard(owner, workspaceId)).status).toBe(201);
    expect((await newBoard(owner, workspaceId)).status).toBe(409);
  });

  it('counts each workspace on its own', async () => {
    const owner = await stack.createUser();
    await fill(owner, await stack.workspaceOf(owner));
    const other = await stack.ok(workspaceSchema, 'POST', '/workspaces', {
      token: owner.token,
      body: { name: 'Other' },
    });

    expect((await newBoard(owner, other.id)).status).toBe(201);
  });

  it('lets exactly 5 of 8 parallel creates through', async () => {
    const owner = await stack.createUser();
    const workspaceId = await stack.workspaceOf(owner);

    const responses = await Promise.all(
      Array.from({ length: 8 }, () => newBoard(owner, workspaceId)),
    );

    expect(statuses(responses)).toEqual(expected(5, 3));
    expect(await boardsIn(owner, workspaceId)).toHaveLength(5);
  });
});

describe('workspaces per person', () => {
  it('allows 3 besides the default one and refuses the 4th', async () => {
    const owner = await stack.createUser();
    for (let i = 0; i < MAX_EXTRA_WORKSPACES; i++) {
      expect((await newWorkspace(owner)).status).toBe(201);
    }

    const fourth = await newWorkspace(owner);

    expect(fourth.status).toBe(409);
    expect(messageOf(fourth.body)).toBe(
      'You can create at most 3 workspaces besides your default one',
    );
    expect(await workspacesOf(owner)).toHaveLength(4);
  });

  it('lets exactly 3 of 6 parallel creates through', async () => {
    const owner = await stack.createUser();

    const responses = await Promise.all(Array.from({ length: 6 }, () => newWorkspace(owner)));

    expect(statuses(responses)).toEqual(expected(3, 3));
    expect(await workspacesOf(owner)).toHaveLength(4);
  });

  it('does not count being an owner member of someone else workspace', async () => {
    const [inviter, invitee] = await Promise.all([stack.createUser(), stack.createUser()]);
    const workspaceId = await stack.workspaceOf(inviter);
    await stack.ok(memberSchema, 'POST', `/workspaces/${workspaceId}/members`, {
      token: inviter.token,
      body: { email: invitee.email, role: 'owner' },
    });

    const responses = [];
    for (let i = 0; i <= MAX_EXTRA_WORKSPACES; i++) responses.push(await newWorkspace(invitee));

    expect(statuses(responses)).toEqual(expected(3, 1));
  });
});

const newEmail = () => `it-${randomUUID()}@example.com`;

const addByEmail = (owner: TestUser, parent: string, email: string) =>
  stack.request('POST', `${parent}/members`, {
    token: owner.token,
    body: { email, role: 'viewer' },
  });

/** Invites fill places without the cost of signing up. */
async function invitePeople(owner: TestUser, parent: string, count: number) {
  for (let i = 0; i < count; i++) {
    expect((await addByEmail(owner, parent, newEmail())).status).toBe(202);
  }
}

const full = 'A workspace can have at most 20 members besides its creator';

describe('members per workspace', () => {
  const setup = async () => {
    const owner = await stack.createUser();
    const boardId = await stack.createBoard(owner);
    const workspace = `/workspaces/${await stack.workspaceOf(owner)}`;
    return { owner, workspace, board: `/boards/${boardId}` };
  };

  it('counts members and pending invites together, each person once', async () => {
    const { owner, workspace, board } = await setup();
    const [member, late] = await Promise.all([stack.createUser(), stack.createUser()]);
    const email = newEmail();
    expect((await addByEmail(owner, workspace, member.email)).status).toBe(201);
    expect((await addByEmail(owner, board, member.email)).status).toBe(201);
    expect((await addByEmail(owner, board, email)).status).toBe(202);
    expect((await addByEmail(owner, workspace, email)).status).toBe(202);
    await invitePeople(owner, board, MAX_WORKSPACE_MEMBERS - 2);

    for (const parent of [board, workspace]) {
      for (const address of [late.email, newEmail()]) {
        const refused = await addByEmail(owner, parent, address);
        expect(refused.status).toBe(409);
        expect(messageOf(refused.body)).toBe(full);
      }
    }
  });

  it('lets someone who already has a place onto a second board when full', async () => {
    const { owner, workspace, board } = await setup();
    const member = await stack.createUser();
    const email = newEmail();
    expect((await addByEmail(owner, board, member.email)).status).toBe(201);
    expect((await addByEmail(owner, board, email)).status).toBe(202);
    await invitePeople(owner, board, MAX_WORKSPACE_MEMBERS - 2);
    const second = `/boards/${await stack.createBoard(owner)}`;

    expect((await addByEmail(owner, second, member.email)).status).toBe(201);
    expect((await addByEmail(owner, second, email)).status).toBe(202);
    expect((await addByEmail(owner, workspace, member.email)).status).toBe(201);
  });

  it('does not let a share link get past a full workspace', async () => {
    const { owner, board } = await setup();
    const [member, outsider] = await Promise.all([stack.createUser(), stack.createUser()]);
    expect((await addByEmail(owner, board, member.email)).status).toBe(201);
    await invitePeople(owner, board, MAX_WORKSPACE_MEMBERS - 1);
    const { token } = await stack.ok(shareLinkSchema, 'POST', `${board}/share-links`, {
      token: owner.token,
      body: { role: 'editor' },
    });
    const join = (user: TestUser) =>
      stack.request('POST', `/share-links/${token}/join`, { token: user.token });

    const refused = await join(outsider);

    expect(refused.status).toBe(409);
    expect(messageOf(refused.body)).toBe(full);
    expect((await stack.request('GET', board, { token: outsider.token })).status).toBe(403);
    // Those who already have a place can still be raised by the link.
    expect((await join(member)).status).toBe(200);
  });

  it('frees a place when an invite is removed', async () => {
    const { owner, board } = await setup();
    await invitePeople(owner, board, MAX_WORKSPACE_MEMBERS);
    const [first] = await stack.ok(z.array(inviteSchema), 'GET', `${board}/invites`, {
      token: owner.token,
    });

    await stack.request('DELETE', `${board}/invites/${first!.id}`, { token: owner.token });

    expect((await addByEmail(owner, board, newEmail())).status).toBe(202);
    expect((await addByEmail(owner, board, newEmail())).status).toBe(409);
  });

  it('never goes over with parallel adds', async () => {
    const { owner, workspace, board } = await setup();
    await invitePeople(owner, board, MAX_WORKSPACE_MEMBERS - 3);

    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) => addByEmail(owner, i % 2 ? board : workspace, newEmail())),
    );

    expect(statuses(responses)).toEqual([202, 202, 202, 409, 409, 409, 409, 409]);
  });
});
