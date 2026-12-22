// The WebSocket side of the permission matrix.
import { randomUUID } from 'node:crypto';
import { signToken } from '@mirro/shared/token';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { JWT_SECRET, startStack, type Stack } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky, type WsClient } from './helpers/ws';

type Team = Awaited<ReturnType<Stack['createTeam']>>;

let stack: Stack;
let team: Team;
beforeAll(async () => {
  stack = await startStack();
  team = await stack.createTeam();
});
afterAll(async () => {
  await stack?.stop();
});

const serverHas = (boardId: string, id: string) =>
  stack.sync.hocuspocus.documents.get(boardId)!.getMap('objects').has(id);

/** Resolves once `observer` sees a cursor that `client` sends after everything before it. */
async function awarenessBarrier(client: WsClient, observer: WsClient) {
  const mark = randomUUID();
  client.provider.setAwarenessField('cursor', mark);
  await waitFor(
    () =>
      [...observer.provider.awareness!.getStates().values()].some((state) => state.cursor === mark),
    'the awareness state',
  );
}

describe.each(['viewer', 'commenter'] as const)('a %s over WebSocket', (role) => {
  it('can watch and send awareness, but never changes the document', async () => {
    const boardId = await stack.createBoard(team.owner);
    await stack.addMember(team.owner, boardId, team[role], role);
    const seeded = await stack.postObject(boardId, team.owner.token, sticky('seed'));
    const editor = await stack.connect(boardId, team.owner.token);

    // Content that exists before connecting goes up in the initial sync, not as an update.
    const offline = new Y.Doc();
    offline.getMap('objects').set('offline', new Y.Map(Object.entries({ id: 'offline' })));
    const reader = stack.tryConnect(boardId, team[role].token, offline);
    expect(await reader.outcome).toBe('synced');

    const created = reader.create(sticky('not allowed'));
    reader.update(seeded, { text: 'overwritten', x: 999 });
    await awarenessBarrier(reader, editor);
    reader.doc.getMap('objects').delete(seeded);
    reader.doc.getMap('meta').set('title', 'hijacked');
    await awarenessBarrier(reader, editor);
    // A later editor edit gets through, in both directions.
    const later = editor.create(sticky('allowed'));
    await editor.acked();

    for (const id of [created, 'offline']) {
      expect(serverHas(boardId, id)).toBe(false);
      expect(editor.doc.getMap('objects').has(id)).toBe(false);
    }
    expect(editor.get(seeded)).toMatchObject({ text: 'seed', x: 10 });
    expect(editor.doc.getMap('meta').size).toBe(0);
    expect(serverHas(boardId, later)).toBe(true);

    reader.destroy();
    editor.destroy();
    await stack.restartSync();
    const stored = await stack.objects(boardId, team.owner.token);
    expect(stored.map((o) => [o.id, o.text])).toEqual([
      [seeded, 'seed'],
      [later, 'allowed'],
    ]);
    expect((await stack.storedObjects(boardId)).map((o) => o.id)).toEqual([seeded, later]);
  });
});

describe('refused connections', () => {
  const refused = async (boardId: string, token: string) => {
    const client = stack.tryConnect(boardId, token);
    const outcome = await client.outcome;
    expect(client.objects()).toEqual([]);
    client.destroy();
    return outcome;
  };

  it.each([
    ['a garbage token', () => 'not-a-token'],
    ['an empty token', () => ''],
    ['a token signed with another secret', () => signToken(team.owner.id, 'x'.repeat(48))],
    ['an expired token', () => signToken(team.owner.id, JWT_SECRET, '-1 minute')],
    ['an unknown user', () => signToken(randomUUID(), JWT_SECRET)],
    ['an outsider', () => team.outsider.token],
  ])('refuses %s', async (_, token) => {
    await stack.postObject(team.boardId, team.owner.token, sticky('secret'));

    expect(await refused(team.boardId, await token())).toBe('denied');
  });

  it.each([
    ['a board that does not exist', () => randomUUID()],
    ['a document name that is not a uuid', () => 'lobby'],
    ['an upper-case board id', () => team.boardId.toUpperCase()],
  ])('refuses %s', async (_, name) => {
    expect(await refused(name(), team.owner.token)).toBe('denied');
  });
});
