// Version history through the real API, sync and Postgres, with two browsers watching.
import { randomUUID } from 'node:crypto';
import { boardVersions } from '@mirro/db';
import { getObjectsMap, objectsResponseSchema, restoreObjects, versionSchema } from '@mirro/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';

import { startStack, type Stack } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky, type WsClient } from './helpers/ws';

type Team = Awaited<ReturnType<Stack['createTeam']>>;

let stack: Stack;
/** Saves an automatic version on practically every write. */
let eager: Stack;
let team: Team;
beforeAll(async () => {
  [stack, eager] = await Promise.all([startStack(), startStack({ autoVersionIntervalMs: 1 })]);
  team = await stack.createTeam();
});
afterAll(async () => {
  await Promise.all([stack?.stop(), eager?.stop()]);
});

const save = (boardId: string, token: string, label: string) =>
  stack.ok(versionSchema, 'POST', `/boards/${boardId}/versions`, { token, body: { label } });
const list = (of: Stack, boardId: string, token: string) =>
  of.ok(z.array(versionSchema), 'GET', `/boards/${boardId}/versions`, { token });
const preview = async (boardId: string, versionId: string, token: string) =>
  (
    await stack.ok(
      objectsResponseSchema,
      'GET',
      `/boards/${boardId}/versions/${versionId}/objects`,
      { token },
    )
  ).objects;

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

const matches = (client: WsClient, expected: unknown) =>
  waitFor(
    () => JSON.stringify(client.objects()) === JSON.stringify(expected),
    'the other client to catch up',
  );

describe('named versions', () => {
  it('are restored live for everyone, and the restore can be undone', async () => {
    const boardId = await stack.createBoard(team.owner);
    await stack.addMember(team.owner, boardId, team.editor, 'editor');
    const a = await stack.connect(boardId, team.owner.token);
    const b = await stack.connect(boardId, team.editor.token);
    const kept = a.create(sticky('kept'));
    const doomed = a.create(sticky('doomed'));
    await a.acked();
    const before = a.objects();

    const version = await save(boardId, team.editor.token, '  Before the mess  ');
    expect(version).toMatchObject({
      label: 'Before the mess',
      createdBy: { id: team.editor.id, name: 'Editor' },
    });
    expect(await list(stack, boardId, team.owner.token)).toEqual([version]);

    await matches(b, before);
    b.update(kept, { text: 'changed', x: 500 });
    b.doc.getMap('objects').delete(doomed);
    b.create(sticky('added'));
    await b.acked();
    await waitFor(() => a.get(kept)?.x === 500 && a.objects().length === 2, 'the edits');
    const messy = a.objects();

    const target = await preview(boardId, version.id, team.owner.token);
    expect(target).toEqual(before);
    const undo = new Y.UndoManager(getObjectsMap(a.doc), {
      trackedOrigins: new Set(['restore']),
    });
    expect(restoreObjects(a.doc, target, 'restore')).toBe(true);
    await matches(b, before);
    await a.acked();
    await waitFor(
      async () => JSON.stringify(await stack.storedObjects(boardId)) === JSON.stringify(before),
      'the restore to be stored',
    );

    undo.undo();
    await matches(b, messy);
    await a.acked();
    await waitFor(
      async () => JSON.stringify(await stack.storedObjects(boardId)) === JSON.stringify(messy),
      'the undo to be stored',
    );
    a.destroy();
    b.destroy();
  });

  it('cannot be restored by a viewer', async () => {
    const boardId = await stack.createBoard(team.owner);
    await stack.addMember(team.owner, boardId, team.viewer, 'viewer');
    const empty = await save(boardId, team.owner.token, 'empty');
    const id = await stack.postObject(boardId, team.owner.token, sticky('stays'));
    const owner = await stack.connect(boardId, team.owner.token);
    const viewer = await stack.connect(boardId, team.viewer.token);

    restoreObjects(viewer.doc, await preview(boardId, empty.id, team.owner.token), 'restore');
    await awarenessBarrier(viewer, owner);

    expect(viewer.objects()).toEqual([]);
    expect(owner.objects().map((o) => o.id)).toEqual([id]);
    expect((await stack.objects(boardId, team.owner.token)).map((o) => o.id)).toEqual([id]);
    owner.destroy();
    viewer.destroy();
  });

  it('refuses a blank or too long label', async () => {
    for (const label of ['   ', 'x'.repeat(101)]) {
      const response = await stack.request('POST', `/boards/${team.boardId}/versions`, {
        token: team.owner.token,
        body: { label },
      });
      expect(response.status).toBe(400);
    }
  });
});

describe('permissions', () => {
  const routes = (versionId: string) =>
    [
      ['GET', `/boards/${team.boardId}/versions`, undefined, 200],
      ['POST', `/boards/${team.boardId}/versions`, { label: 'v' }, 201],
      ['GET', `/boards/${team.boardId}/versions/${versionId}/objects`, undefined, 200],
    ] as const;

  it('lets editors and owners in, and nobody else', async () => {
    const version = await save(team.boardId, team.owner.token, 'matrix');
    for (const [method, path, body, success] of routes(version.id)) {
      const status = async (token?: string) =>
        (await stack.request(method, path, { token, body })).status;
      for (const user of [team.viewer, team.commenter, team.outsider]) {
        expect(await status(user.token)).toBe(403);
      }
      expect(await status()).toBe(401);
      for (const user of [team.editor, team.owner]) expect(await status(user.token)).toBe(success);
    }
  });

  it('does not serve a version through another board', async () => {
    const version = await save(team.boardId, team.owner.token, 'mine');
    const other = await stack.createBoard(team.outsider);
    for (const versionId of [version.id, randomUUID()]) {
      const path = `/boards/${other}/versions/${versionId}/objects`;
      const response = await stack.request('GET', path, { token: team.outsider.token });
      expect(response.status).toBe(404);
    }
  });
});

describe('automatic versions', () => {
  it('are saved after an edit, and pruned to the newest 50, sparing named ones', async () => {
    const owner = await eager.createUser();
    const boardId = await eager.createBoard(owner);
    const old = (minute: number, label: string | null) => ({
      boardId,
      label,
      state: Y.encodeStateAsUpdate(new Y.Doc()),
      createdAt: new Date(Date.UTC(2020, 0, 1, 0, minute)),
    });
    await eager.db
      .insert(boardVersions)
      .values([old(0, 'named'), ...Array.from({ length: 55 }, (_, i) => old(i + 1, null))]);

    // A version holds what was stored before the write that made it due.
    await eager.postObject(boardId, owner.token, sticky('fresh'));
    await eager.postObject(boardId, owner.token, sticky('later'));

    const rows = () =>
      eager.db.select().from(boardVersions).where(eq(boardVersions.boardId, boardId));
    await waitFor(async () => (await rows()).length === 51, 'the pruning');
    const versions = await list(eager, boardId, owner.token);
    expect(versions[0]).toMatchObject({ label: null, createdBy: null });
    expect(versions.at(-1)!.label).toBe('named');
    // The six oldest automatic ones are gone.
    expect(versions.at(-2)!.createdAt).toBe(new Date(Date.UTC(2020, 0, 1, 0, 7)).toISOString());
    const saved = await eager.ok(
      objectsResponseSchema,
      'GET',
      `/boards/${boardId}/versions/${versions[0]!.id}/objects`,
      { token: owner.token },
    );
    expect(saved.objects.map((o) => o.text)).toEqual(['fresh']);
  });

  it('keeps the board that "delete everything" replaced', async () => {
    const owner = await eager.createUser();
    const boardId = await eager.createBoard(owner);
    // One write on an empty board, so there is nothing to make a version of yet.
    await eager.syncClient.apply(boardId, {
      ops: ['one', 'two', 'three'].map((text) => ({
        op: 'create',
        object: sticky(text),
        createdBy: owner.id,
      })),
      origin: 'test',
    });
    const client = await eager.connect(boardId, owner.token);
    const before = client.objects();
    expect(await list(eager, boardId, owner.token)).toEqual([]);

    client.doc.transact(() => {
      const objects = getObjectsMap(client.doc);
      for (const id of [...objects.keys()]) objects.delete(id);
    });
    await client.acked();

    const newest = await waitFor(
      async () => (await list(eager, boardId, owner.token))[0],
      'the automatic version',
    );
    const saved = await eager.ok(
      objectsResponseSchema,
      'GET',
      `/boards/${boardId}/versions/${newest.id}/objects`,
      { token: owner.token },
    );
    expect(saved.objects).toEqual(before);
    expect(await eager.storedObjects(boardId)).toEqual([]);
    client.destroy();
  });
});
