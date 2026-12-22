// The REST side of the permission matrix (PLAN.md section 4).
import { randomUUID } from 'node:crypto';
import {
  boardSchema,
  errorResponseSchema,
  inviteSchema,
  memberSchema,
  shareLinkSchema,
  type Role,
} from '@mirro/shared';
import { signToken } from '@mirro/shared/token';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { shape } from './helpers/shape';
import { JWT_SECRET, startStack, type Stack, type TestUser } from './helpers/stack';
import { sticky } from './helpers/ws';

type Team = Awaited<ReturnType<Stack['createTeam']>>;
type Actor = Role | 'outsider' | 'anonymous';

let stack: Stack;
let team: Team;
/** A fifth member for the member-management routes to act on. */
let target: TestUser;
let objectId: string;
let shareToken: string;
let inviteId: string;
const actors: [string, string | undefined, Actor][] = [];

beforeAll(async () => {
  stack = await startStack();
  team = await stack.createTeam();
  const { boardId, owner } = team;
  target = await stack.createUser('Target');
  await stack.addMember(owner, boardId, target, 'viewer');
  objectId = await stack.postObject(boardId, owner.token, sticky('seed'));
  const link = await stack.ok(shareLinkSchema, 'POST', `/boards/${boardId}/share-links`, {
    token: owner.token,
    body: { role: 'viewer' },
  });
  shareToken = link.token;
  const invite = await stack.ok(inviteSchema, 'POST', `/boards/${boardId}/members`, {
    token: owner.token,
    body: { email: `pending-${randomUUID()}@example.com`, role: 'viewer' },
  });
  inviteId = invite.id;

  actors.push(
    ['no token', undefined, 'anonymous'],
    ['a garbage token', 'not-a-token', 'anonymous'],
    ['a token signed with another secret', await signToken(owner.id, 'x'.repeat(48)), 'anonymous'],
    ['an expired token', await signToken(owner.id, JWT_SECRET, '-1 minute'), 'anonymous'],
    ['an outsider', team.outsider.token, 'outsider'],
    ['a viewer', team.viewer.token, 'viewer'],
    ['a commenter', team.commenter.token, 'commenter'],
    ['an editor', team.editor.token, 'editor'],
    ['the owner', owner.token, 'owner'],
  );
});
afterAll(async () => {
  await stack?.stop();
});

const RANK: Record<Actor, number> = {
  anonymous: -2,
  outsider: -1,
  viewer: 0,
  commenter: 1,
  editor: 2,
  owner: 3,
};

const board = () => `/boards/${team.boardId}`;
const send = (method: string, path: () => string, body?: () => unknown) => {
  return (token: string | undefined) =>
    stack.request(method, path(), { token, ...(body && { body: body() }) });
};

interface Action {
  name: string;
  min: Role;
  success: number;
  run: ReturnType<typeof send>;
}

const action = (name: string, min: Role, success: number, run: Action['run']): Action => ({
  name,
  min,
  success,
  run,
});

// Denied actors are tried first, so the destructive actions come out right: only the owner,
// who is tried last, can get through them.
const actions: Action[] = [
  action(
    'read objects',
    'viewer',
    200,
    send('GET', () => `${board()}/objects`),
  ),
  action(
    'create an object',
    'editor',
    201,
    send(
      'POST',
      () => `${board()}/objects`,
      () => sticky('matrix'),
    ),
  ),
  action(
    'patch an object',
    'editor',
    200,
    send(
      'PATCH',
      () => `${board()}/objects/${objectId}`,
      () => ({ x: 99 }),
    ),
  ),
  action('read the board', 'viewer', 200, send('GET', board)),
  action(
    'rename the board',
    'editor',
    200,
    send('PATCH', board, () => ({ title: 'Renamed' })),
  ),
  action(
    'list members',
    'viewer',
    200,
    send('GET', () => `${board()}/members`),
  ),
  action(
    'change a member role',
    'owner',
    200,
    send(
      'PATCH',
      () => `${board()}/members/${target.id}`,
      () => ({ role: 'commenter' }),
    ),
  ),
  action(
    'add a member',
    'owner',
    201,
    send(
      'POST',
      () => `${board()}/members`,
      () => ({ email: team.outsider.email, role: 'viewer' }),
    ),
  ),
  action(
    'remove a member',
    'owner',
    204,
    send('DELETE', () => `${board()}/members/${target.id}`),
  ),
  action(
    'list invites',
    'owner',
    200,
    send('GET', () => `${board()}/invites`),
  ),
  action(
    'invite an email without an account',
    'owner',
    202,
    send(
      'POST',
      () => `${board()}/members`,
      () => ({ email: 'matrix-invitee@example.com', role: 'viewer' }),
    ),
  ),
  action('remove an invite', 'owner', 204, (token) =>
    stack.request('DELETE', `${board()}/invites/${inviteId}`, { token }),
  ),
  action(
    'list share links',
    'owner',
    200,
    send('GET', () => `${board()}/share-links`),
  ),
  action(
    'create a share link',
    'owner',
    201,
    send(
      'POST',
      () => `${board()}/share-links`,
      () => ({ role: 'editor' }),
    ),
  ),
  action(
    'revoke a share link',
    'owner',
    204,
    send('DELETE', () => `${board()}/share-links/${shareToken}`),
  ),
];

/** Everything a denied request could have changed. */
async function observable() {
  const token = team.owner.token;
  return {
    objects: await stack.objects(team.boardId, token),
    board: await stack.ok(boardSchema, 'GET', board(), { token }),
    members: await stack.ok(z.array(memberSchema), 'GET', `${board()}/members`, { token }),
    links: await stack.ok(z.array(shareLinkSchema), 'GET', `${board()}/share-links`, { token }),
    invites: await stack.ok(z.array(inviteSchema), 'GET', `${board()}/invites`, { token }),
  };
}

describe('permission matrix', () => {
  it.each(actions)('$name needs $min', async ({ min, success, run }) => {
    const before = await observable();
    const denied: string[] = [];
    const expected: string[] = [];
    const allowed = actors.filter(([, , role]) => RANK[role] >= RANK[min]);

    for (const [who, token, role] of actors) {
      if (RANK[role] >= RANK[min]) continue;
      const response = await run(token);
      denied.push(`${who}: ${response.status}`);
      expected.push(`${who}: ${role === 'anonymous' ? 401 : 403}`);
      if (response.status >= 400) shape(errorResponseSchema, response.body);
    }
    expect(denied).toEqual(expected);
    expect(await observable()).toEqual(before);

    for (const [who, token] of allowed) {
      expect(`${who}: ${(await run(token)).status}`).toBe(`${who}: ${success}`);
    }
  });

  it('delete the board needs owner', async () => {
    for (const [who, token, role] of actors) {
      if (role === 'owner') continue;
      const response = await stack.request('DELETE', board(), { token });
      expect(`${who}: ${response.status}`).toBe(`${who}: ${role === 'anonymous' ? 401 : 403}`);
    }

    const doomed = await stack.createBoard(team.owner);
    const client = await stack.connect(doomed, team.owner.token);
    const deleted = await stack.request('DELETE', `/boards/${doomed}`, { token: team.owner.token });

    expect(deleted.status).toBe(204);
    const read = await stack.request('GET', `/boards/${doomed}`, { token: team.owner.token });
    expect(read.status).toBe(404);
    client.destroy();
  });

  it('lets a member leave, but not remove anyone else', async () => {
    const leaver = await stack.createUser();
    await stack.addMember(team.owner, team.boardId, leaver, 'viewer');
    const token = leaver.token;

    const other = await stack.request('DELETE', `${board()}/members/${team.editor.id}`, { token });
    const self = await stack.request('DELETE', `${board()}/members/${leaver.id}`, { token });
    const after = await stack.request('GET', board(), { token });

    expect([other.status, self.status, after.status]).toEqual([403, 204, 403]);
  });
});

describe('bad requests', () => {
  const invalid = async (method: string, path: string, body: unknown) => {
    const response = await stack.request(method, path, { token: team.owner.token, body });
    expect(response.status).toBe(400);
    return shape(errorResponseSchema, response.body).error.issues ?? [];
  };

  it.each([
    ['missing fields', { type: 'sticky' }],
    ['an unknown type', { ...sticky('x'), type: 'blob' }],
    ['a variant of another type', { ...sticky('x'), variant: 'diamond' }],
    ['a negative width', { ...sticky('x'), w: -1 }],
  ])('rejects a new object with %s, listing the issues', async (_, body) => {
    const before = await stack.objects(team.boardId, team.owner.token);

    expect(await invalid('POST', `${board()}/objects`, body)).not.toEqual([]);

    expect(await stack.objects(team.boardId, team.owner.token)).toEqual(before);
  });

  it.each([
    ['an immutable field', { type: 'rect' }],
    ['a wrong value type', { x: 'left' }],
    // Only the sync server knows the object's type, so this one comes back from it.
    ['a variant of another type', { variant: 'diamond' }],
  ])('rejects a patch with %s, listing the issues', async (_, body) => {
    const before = await stack.objects(team.boardId, team.owner.token);

    expect(await invalid('PATCH', `${board()}/objects/${objectId}`, body)).not.toEqual([]);

    expect(await stack.objects(team.boardId, team.owner.token)).toEqual(before);
  });

  it('answers 404 for an unknown object', async () => {
    const response = await stack.request('PATCH', `${board()}/objects/${randomUUID()}`, {
      token: team.owner.token,
      body: { x: 1 },
    });

    expect(response.status).toBe(404);
  });

  it.each([
    ['an unknown board', randomUUID(), 404],
    ['a malformed board id', 'not-a-uuid', 400],
  ])('answers %s with %s', async (_, id, status) => {
    const token = team.owner.token;

    const responses = await Promise.all([
      stack.request('GET', `/boards/${id}`, { token }),
      stack.request('GET', `/boards/${id}/objects`, { token }),
      stack.request('POST', `/boards/${id}/objects`, { token, body: sticky('x') }),
      stack.request('PATCH', `/boards/${id}/objects/abc`, { token, body: { x: 1 } }),
      stack.request('DELETE', `/boards/${id}`, { token }),
    ]);

    expect(responses.map((r) => r.status)).toEqual(Array(5).fill(status));
  });
});
