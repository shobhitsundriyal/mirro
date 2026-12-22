// Accounts, workspaces, boards, members and share links.
import { randomUUID } from 'node:crypto';
import {
  authResponseSchema,
  boardSchema,
  errorResponseSchema,
  joinResponseSchema,
  memberSchema,
  shareLinkSchema,
  userSchema,
  workspaceSchema,
  type ShareLinkRole,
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

const account = () => ({
  email: `it-${randomUUID()}@example.com`,
  name: 'Ada',
  password: 'correct horse battery',
});

describe('signup and login', () => {
  it('signs up, logs in and reads the profile', async () => {
    const { email, name, password } = account();

    const signup = await stack.request('POST', '/auth/signup', { body: { email, name, password } });
    expect(signup.status).toBe(201);
    const { user } = shape(authResponseSchema, signup.body);
    const login = await stack.ok(authResponseSchema, 'POST', '/auth/login', {
      body: { email: ` ${email.toUpperCase()} `, password },
    });
    const me = await stack.ok(userSchema, 'GET', '/auth/me', { token: login.token });

    expect(me).toEqual({ id: user.id, email, name });
    expect(JSON.stringify([signup.body, me])).not.toMatch(/passwordHash|argon2/i);
  });

  it('gives the same 401 for a wrong password and an unknown email', async () => {
    const body = account();
    await stack.ok(authResponseSchema, 'POST', '/auth/signup', { body });

    const wrong = await stack.request('POST', '/auth/login', {
      body: { email: body.email, password: 'wrong password' },
    });
    const unknown = await stack.request('POST', '/auth/login', {
      body: { email: account().email, password: body.password },
    });

    expect(wrong.status).toBe(401);
    expect(unknown).toEqual(wrong);
    shape(errorResponseSchema, wrong.body);
  });

  it('refuses an email that differs only in case', async () => {
    const body = account();
    await stack.ok(authResponseSchema, 'POST', '/auth/signup', { body });

    const again = await stack.request('POST', '/auth/signup', {
      body: { ...body, email: body.email.toUpperCase() },
    });

    expect(again.status).toBe(409);
  });

  it('lets exactly one of two parallel signups through', async () => {
    const body = account();

    const responses = await Promise.all([
      stack.request('POST', '/auth/signup', { body }),
      stack.request('POST', '/auth/signup', {
        body: { ...body, email: body.email.toUpperCase() },
      }),
    ]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

async function createLink(owner: TestUser, boardId: string, role: ShareLinkRole, extra = {}) {
  return stack.ok(shareLinkSchema, 'POST', `/boards/${boardId}/share-links`, {
    token: owner.token,
    body: { role, ...extra },
  });
}

const join = (linkToken: string, user: TestUser) =>
  stack.request('POST', `/share-links/${linkToken}/join`, { token: user.token });

const joinedRole = async (linkToken: string, user: TestUser) =>
  shape(joinResponseSchema, (await join(linkToken, user)).body).role;

const roleOn = async (boardId: string, user: TestUser) =>
  (await stack.ok(boardSchema, 'GET', `/boards/${boardId}`, { token: user.token })).role;

describe('share links', () => {
  it.each(['viewer', 'commenter', 'editor'] as const)('grants %s on joining', async (role) => {
    const [owner, guest] = await Promise.all([stack.createUser(), stack.createUser()]);
    const boardId = await stack.createBoard(owner);
    const link = await createLink(owner, boardId, role);

    const response = await join(link.token, guest);

    expect(response.status).toBe(200);
    expect(shape(joinResponseSchema, response.body)).toEqual({ boardId, role });
    expect(await roleOn(boardId, guest)).toBe(role);
  });

  it('never lowers an existing role, and raises a lower one', async () => {
    const { boardId, owner, editor, viewer } = await stack.createTeam();
    const low = await createLink(owner, boardId, 'viewer');
    const high = await createLink(owner, boardId, 'editor');

    for (const [user, role] of [
      [owner, 'owner'],
      [editor, 'editor'],
    ] as const) {
      expect(await joinedRole(low.token, user)).toBe(role);
      expect(await roleOn(boardId, user)).toBe(role);
    }
    expect(await joinedRole(high.token, viewer)).toBe('editor');
    expect(await roleOn(boardId, viewer)).toBe('editor');
  });

  it('answers 404 for revoked, expired and unknown links', async () => {
    const [owner, guest] = await Promise.all([stack.createUser(), stack.createUser()]);
    const boardId = await stack.createBoard(owner);
    const revoked = await createLink(owner, boardId, 'editor');
    const expired = await createLink(owner, boardId, 'editor', {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const path = `/boards/${boardId}/share-links/${revoked.token}`;
    const revoke = await stack.request('DELETE', path, { token: owner.token });
    expect(revoke.status).toBe(204);

    for (const token of [revoked.token, expired.token, 'no-such-link']) {
      expect((await join(token, guest)).status).toBe(404);
    }
    const read = await stack.request('GET', `/boards/${boardId}`, { token: guest.token });
    expect(read.status).toBe(403);
  });

  it('cannot grant ownership', async () => {
    const owner = await stack.createUser();
    const boardId = await stack.createBoard(owner);

    const response = await stack.request('POST', `/boards/${boardId}/share-links`, {
      token: owner.token,
      body: { role: 'owner' },
    });

    expect(response.status).toBe(400);
  });
});

async function workspaceWithEditor() {
  const [owner, member] = await Promise.all([stack.createUser(), stack.createUser()]);
  const workspaceId = await stack.workspaceOf(owner);
  await stack.ok(memberSchema, 'POST', `/workspaces/${workspaceId}/members`, {
    token: owner.token,
    body: { email: member.email, role: 'editor' },
  });
  const boardId = await stack.createBoard(owner);
  return { owner, member, workspaceId, boardId };
}

const restrictToViewer = (owner: TestUser, boardId: string, member: TestUser) =>
  stack.ok(memberSchema, 'PATCH', `/boards/${boardId}/members/${member.id}`, {
    token: owner.token,
    body: { role: 'viewer' },
  });

describe('workspaces and members', () => {
  it('creates a workspace owned by its creator', async () => {
    const owner = await stack.createUser();

    const created = await stack.ok(workspaceSchema, 'POST', '/workspaces', {
      token: owner.token,
      body: { name: 'Second' },
    });
    const all = await stack.ok(z.array(workspaceSchema), 'GET', '/workspaces', {
      token: owner.token,
    });

    expect(created).toMatchObject({ name: 'Second', role: 'owner', isDefault: false });
    expect(all).toHaveLength(2);
  });

  it('gives a new signup one default workspace that can hold boards', async () => {
    const owner = await stack.createUser();

    const all = await stack.ok(z.array(workspaceSchema), 'GET', '/workspaces', {
      token: owner.token,
    });
    const board = await stack.request('POST', '/boards', {
      token: owner.token,
      body: { workspaceId: all[0]!.id, title: 'First board' },
    });

    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ role: 'owner', isDefault: true });
    expect(board.status).toBe(201);
  });

  // The invite is an owner role on an older workspace, the case most likely to take the default.
  it('keeps the default on the caller own workspace when invited to an older one', async () => {
    const inviter = await stack.createUser();
    const invitee = await stack.createUser();
    const olderId = await stack.workspaceOf(inviter);
    await stack.ok(memberSchema, 'POST', `/workspaces/${olderId}/members`, {
      token: inviter.token,
      body: { email: invitee.email, role: 'owner' },
    });

    const all = await stack.ok(z.array(workspaceSchema), 'GET', '/workspaces', {
      token: invitee.token,
    });

    expect(all.map((w) => w.id)).toHaveLength(2);
    expect(all[0]).toMatchObject({ id: await stack.workspaceOf(invitee), isDefault: true });
    expect(all.filter((w) => w.isDefault)).toHaveLength(1);
    expect(all[1]).toMatchObject({ id: olderId, isDefault: false });
  });

  it('keeps the default when a second workspace is created', async () => {
    const owner = await stack.createUser();
    const before = await stack.ok(z.array(workspaceSchema), 'GET', '/workspaces', {
      token: owner.token,
    });

    const created = await stack.ok(workspaceSchema, 'POST', '/workspaces', {
      token: owner.token,
      body: { name: 'Team' },
    });
    const after = await stack.ok(z.array(workspaceSchema), 'GET', '/workspaces', {
      token: owner.token,
    });

    expect(created.isDefault).toBe(false);
    expect(after[0]).toMatchObject({ id: before[0]!.id, isDefault: true });
    expect(after.filter((w) => w.isDefault)).toHaveLength(1);
  });

  it('shows its boards to a workspace editor', async () => {
    const { member, boardId } = await workspaceWithEditor();

    const boards = await stack.ok(z.array(boardSchema), 'GET', '/boards', { token: member.token });

    expect(boards.map((b) => [b.id, b.role])).toContainEqual([boardId, 'editor']);
    expect(await roleOn(boardId, member)).toBe('editor');
  });

  it('lets a lower board role override the workspace role', async () => {
    const { owner, member, boardId } = await workspaceWithEditor();

    await restrictToViewer(owner, boardId, member);

    expect(await roleOn(boardId, member)).toBe('viewer');
    const boards = await stack.ok(z.array(boardSchema), 'GET', '/boards', { token: member.token });
    expect(boards.find((b) => b.id === boardId)?.role).toBe('viewer');
    const write = await stack.request('POST', `/boards/${boardId}/objects`, {
      token: member.token,
      body: { type: 'sticky', x: 0, y: 0, w: 1, h: 1, text: '' },
    });
    expect(write.status).toBe(403);
  });

  // Regression: leaving the board dropped the restricting row and restored the workspace role.
  it('does not let a restricted workspace editor lift the restriction by leaving', async () => {
    const { owner, member, boardId } = await workspaceWithEditor();
    await restrictToViewer(owner, boardId, member);
    const own = `/boards/${boardId}/members/${member.id}`;

    const leave = await stack.request('DELETE', own, { token: member.token });
    const rename = await stack.request('PATCH', `/boards/${boardId}`, {
      token: member.token,
      body: { title: 'Mine now' },
    });

    expect([leave.status, rename.status]).toEqual([403, 403]);
    expect(await roleOn(boardId, member)).toBe('viewer');

    const restored = await stack.request('DELETE', own, { token: owner.token });
    expect(restored.status).toBe(204);
    expect(await roleOn(boardId, member)).toBe('editor');
  });

  it('lets someone with only a board role leave', async () => {
    const { boardId, editor } = await stack.createTeam();

    const leave = await stack.request('DELETE', `/boards/${boardId}/members/${editor.id}`, {
      token: editor.token,
    });
    const read = await stack.request('GET', `/boards/${boardId}`, { token: editor.token });

    expect([leave.status, read.status]).toEqual([204, 403]);
  });

  it('never removes or demotes the workspace owner', async () => {
    const { owner, member, workspaceId, boardId } = await workspaceWithEditor();
    await stack.ok(memberSchema, 'PATCH', `/workspaces/${workspaceId}/members/${member.id}`, {
      token: owner.token,
      body: { role: 'owner' },
    });
    const viewer = { role: 'viewer' };

    for (const actor of [owner, member]) {
      const token = actor.token;
      for (const base of [`/workspaces/${workspaceId}`, `/boards/${boardId}`]) {
        const path = `${base}/members/${owner.id}`;
        const patch = await stack.request('PATCH', path, { token, body: viewer });
        const remove = await stack.request('DELETE', path, { token });
        expect([patch.status, remove.status]).toEqual([409, 409]);
      }
    }
    expect(await roleOn(boardId, owner)).toBe('owner');
  });
});
