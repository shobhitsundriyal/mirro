// Access changes apply to connections that are already open.
import { randomUUID } from 'node:crypto';
import type { Role } from '@mirro/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { startStack, type Stack, type TestUser } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky, type WsClient } from './helpers/ws';

let stack: Stack;
/** The API cannot reach sync about access changes: only the periodic sweep can catch them. */
let sweeping: Stack;
beforeAll(async () => {
  [stack, sweeping] = await Promise.all([
    startStack(),
    startStack({ failAccessChanged: true, accessSweepMs: 100 }),
  ]);
});
afterAll(async () => {
  await Promise.all([stack?.stop(), sweeping?.stop()]);
});

const setRole = (of: Stack, owner: TestUser, boardId: string, user: TestUser, role: Role) =>
  of.ok(z.unknown(), 'PATCH', `/boards/${boardId}/members/${user.id}`, {
    token: owner.token,
    body: { role },
  });

const removeMember = (of: Stack, owner: TestUser, boardId: string, user: TestUser) =>
  of.ok(z.unknown(), 'DELETE', `/boards/${boardId}/members/${user.id}`, { token: owner.token });

async function session(of: Stack) {
  const team = await of.createTeam();
  const observer = await of.connect(team.boardId, team.owner.token);
  const editorClient = await of.connect(team.boardId, team.editor.token);
  const first = editorClient.create(sticky('while editor'));
  await editorClient.acked();
  await waitFor(() => observer.get(first), 'the first edit');
  return { ...team, observer, editorClient, first };
}

/** Makes an edit and returns once the server has certainly processed and refused it. */
async function refusedEdit(client: WsClient, observer: WsClient) {
  const id = client.create(sticky('while not allowed'));
  const mark = randomUUID();
  client.provider.setAwarenessField('cursor', mark);
  await waitFor(
    () => [...observer.provider.awareness!.getStates().values()].some((s) => s.cursor === mark),
    'the awareness barrier',
  );
  return id;
}

describe('a role change while connected', () => {
  it('demotes and promotes without a reconnect', async () => {
    const s = await session(stack);
    const { boardId, owner, editor, observer, editorClient } = s;

    await setRole(stack, owner, boardId, editor, 'viewer');
    await waitFor(() => editorClient.roles.includes('viewer'), 'the role message');
    const refused = await refusedEdit(editorClient, observer);
    // A later write is stored and arrives, and the refused one is not with it.
    const barrier = await stack.postObject(boardId, owner.token, sticky('barrier'));
    await waitFor(() => observer.get(barrier), 'the barrier');
    expect(observer.get(refused)).toBeUndefined();
    expect((await stack.storedObjects(boardId)).map((o) => o.id)).toEqual([s.first, barrier]);
    // It can still read.
    await waitFor(() => editorClient.get(barrier), 'reads after demotion');

    await setRole(stack, owner, boardId, editor, 'editor');
    await waitFor(() => editorClient.roles.at(-1) === 'editor', 'the promotion message');
    // The server never got the refused edit, so later ones depend on it until a resync.
    editorClient.provider.forceSync();
    const again = editorClient.create(sticky('editor again'));
    await waitFor(() => observer.get(again), 'an edit after promotion');
    expect(editorClient.closes).toEqual([]);
  });

  it('accepts edits right after a promotion when nothing was refused', async () => {
    const { boardId, owner, editor, observer, editorClient } = await session(stack);

    await setRole(stack, owner, boardId, editor, 'commenter');
    await waitFor(() => editorClient.roles.includes('commenter'), 'the demotion');
    await setRole(stack, owner, boardId, editor, 'editor');
    await waitFor(() => editorClient.roles.at(-1) === 'editor', 'the promotion');
    const id = editorClient.create(sticky('straight away'));

    await waitFor(() => observer.get(id), 'the edit');
    expect(editorClient.roles).toEqual(['commenter', 'editor']);
  });

  it('upgrades a connected viewer', async () => {
    const { boardId, owner, viewer } = await stack.createTeam();
    const observer = await stack.connect(boardId, owner.token);
    const client = await stack.connect(boardId, viewer.token);

    await setRole(stack, owner, boardId, viewer, 'editor');
    await waitFor(() => client.roles.includes('editor'), 'the role message');
    const id = client.create(sticky('now allowed'));

    await waitFor(() => observer.get(id), 'the edit');
  });

  it('closes the connection of a removed member and keeps them out', async () => {
    const { boardId, owner, editor, observer, editorClient } = await session(stack);
    const connectionsOf = (userId: string) =>
      stack.sync.hocuspocus.documents
        .get(boardId)!
        .getConnections()
        .filter((c) => (c.context as { userId: string }).userId === userId).length;
    expect(connectionsOf(editor.id)).toBe(1);

    await removeMember(stack, owner, boardId, editor);
    await waitFor(() => editorClient.closes.length > 0, 'the close');
    await waitFor(() => connectionsOf(editor.id) === 0, 'the server to drop the connection');
    const late = editorClient.create(sticky('after removal'));
    const hidden = await stack.postObject(boardId, owner.token, sticky('not for them'));
    await waitFor(() => observer.get(hidden), 'the barrier');

    expect(observer.get(late)).toBeUndefined();
    expect(editorClient.get(hidden)).toBeUndefined();
    editorClient.destroy();
    expect(await stack.tryConnect(boardId, editor.token).outcome).toBe('denied');
  });

  it('applies a workspace role change to open boards', async () => {
    const [owner, member] = await Promise.all([stack.createUser(), stack.createUser()]);
    const workspaceId = await stack.workspaceOf(owner);
    const members = `/workspaces/${workspaceId}/members`;
    await stack.ok(z.unknown(), 'POST', members, {
      token: owner.token,
      body: { email: member.email, role: 'editor' },
    });
    const boardId = await stack.createBoard(owner);
    const client = await stack.connect(boardId, member.token);

    await stack.ok(z.unknown(), 'PATCH', `${members}/${member.id}`, {
      token: owner.token,
      body: { role: 'viewer' },
    });

    await waitFor(() => client.roles.includes('viewer'), 'the role message');
  });
});

describe('when sync cannot be told', () => {
  it('still demotes through the periodic sweep', async () => {
    const { boardId, owner, editor, observer, editorClient } = await session(sweeping);

    await setRole(sweeping, owner, boardId, editor, 'viewer');
    await waitFor(() => editorClient.roles.includes('viewer'), 'the sweep');
    const refused = await refusedEdit(editorClient, observer);
    const barrier = await sweeping.postObject(boardId, owner.token, sticky('barrier'));
    await waitFor(() => observer.get(barrier), 'the barrier');

    expect(observer.get(refused)).toBeUndefined();
  });

  it('still removes through the periodic sweep', async () => {
    const { boardId, owner, editor, editorClient } = await session(sweeping);

    await removeMember(sweeping, owner, boardId, editor);

    await waitFor(() => editorClient.closes.length > 0, 'the sweep to close the connection');
  });
});
