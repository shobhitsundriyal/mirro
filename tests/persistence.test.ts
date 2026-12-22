// Nothing that was accepted may be lost, whatever the sync server does next.
import { boardSnapshots, boardUpdates } from '@mirro/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startStack, type Stack, type TestUser } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky, type WsClient } from './helpers/ws';

let stack: Stack;
/** Debounce far longer than the test, so only unload and shutdown can save WebSocket edits. */
let lazy: Stack;
let owner: TestUser;
let lazyOwner: TestUser;
beforeAll(async () => {
  [stack, lazy] = await Promise.all([startStack(), startStack({ debounceMs: 60_000 })]);
  [owner, lazyOwner] = await Promise.all([stack.createUser(), lazy.createUser()]);
});
afterAll(async () => {
  await Promise.all([stack?.stop(), lazy?.stop()]);
});

const texts = async (of: Stack, boardId: string, token: string) =>
  (await of.objects(boardId, token)).map((o) => o.text).sort();

const snapshotOf = async (boardId: string) =>
  (await stack.db.select().from(boardSnapshots).where(eq(boardSnapshots.boardId, boardId)))[0];
const updatesOf = (boardId: string) =>
  stack.db.select().from(boardUpdates).where(eq(boardUpdates.boardId, boardId));

/** Runs `count` jobs, at most `width` at a time. */
async function pool(count: number, width: number, job: (index: number) => Promise<unknown>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < count) await job(next++);
    }),
  );
}

/** A snapshot was taken, and every update row it covers is gone. */
async function expectCompacted(boardId: string, written: number) {
  const snapshot = await waitFor(() => snapshotOf(boardId), 'a snapshot', 10_000);
  await waitFor(async () => {
    const { seqUpto } = (await snapshotOf(boardId))!;
    return (await updatesOf(boardId)).every((row) => row.id > seqUpto);
  }, 'covered rows to be deleted');
  expect(snapshot.state.byteLength).toBeGreaterThan(0);
  expect((await updatesOf(boardId)).length).toBeLessThan(written);
}

describe('persistence', () => {
  it('has a REST write on disk as soon as it answers', async () => {
    const boardId = await lazy.createBoard(lazyOwner);

    const id = await lazy.postObject(boardId, lazyOwner.token, sticky('rest'));

    expect((await lazy.storedObjects(boardId)).map((o) => o.id)).toEqual([id]);
    await lazy.restartSync();
    expect(await texts(lazy, boardId, lazyOwner.token)).toEqual(['rest']);
  });

  it('keeps a WebSocket edit after the client disconnects', async () => {
    const boardId = await lazy.createBoard(lazyOwner);
    const client = await lazy.connect(boardId, lazyOwner.token);
    client.create(sticky('typed'));
    await client.acked();

    client.destroy();

    await waitFor(
      async () => (await lazy.storedObjects(boardId)).length === 1,
      'the unload to store the edit',
    );
    await lazy.restartSync();
    expect(await texts(lazy, boardId, lazyOwner.token)).toEqual(['typed']);
  });

  it('keeps a WebSocket edit when the server shuts down with the client connected', async () => {
    const boardId = await lazy.createBoard(lazyOwner);
    const client = await lazy.connect(boardId, lazyOwner.token);
    client.create(sticky('still connected'));
    await client.acked();

    await lazy.restartSync();
    client.destroy();

    expect(await texts(lazy, boardId, lazyOwner.token)).toEqual(['still connected']);
  });
});

describe('compaction', () => {
  it('folds many small updates into a snapshot and loads the same state', async () => {
    const boardId = await stack.createBoard(owner);
    const id = await stack.postObject(boardId, owner.token, sticky('moving'));
    // One at a time: each write is stored before the next, so each gets its own row.
    for (let x = 1; x <= 230; x++) {
      await stack.syncClient.apply(boardId, {
        ops: [{ op: 'update', id, patch: { x } }],
        origin: 'test',
      });
    }
    const before = await stack.objects(boardId, owner.token);

    await expectCompacted(boardId, 200);
    await stack.restartSync();

    expect(before[0]!.x).toBe(230);
    expect(await stack.objects(boardId, owner.token)).toEqual(before);
  });

  it('loses nothing when it runs under concurrent writes', async () => {
    const boardId = await stack.createBoard(owner);
    const client = await stack.connect(boardId, owner.token);
    // 20 kB each, so the 512 kB threshold is crossed again and again.
    const filler = 'x'.repeat(20_000);
    const ids: string[] = [];

    await Promise.all([
      pool(120, 8, async (i) => {
        ids.push(await stack.postObject(boardId, owner.token, sticky(`${i}:${filler}`)));
      }),
      pool(40, 1, async (i) => {
        ids.push(client.create(sticky(`ws ${i}:${filler}`)));
        await client.acked();
      }),
    ]);
    await expectCompacted(boardId, 160);
    client.destroy();
    await stack.restartSync();

    const loaded = await stack.objects(boardId, owner.token);
    expect(loaded.map((o) => o.id).sort()).toEqual(ids.sort());
    expect(loaded.every((o) => o.text.endsWith(filler))).toBe(true);
  });

  it('loses nothing with two sync servers on one database', async () => {
    const boardId = await stack.createBoard(owner);
    const second = await stack.addSync();
    const onFirst = await stack.connect(boardId, owner.token);
    const onSecond = await stack.connect(boardId, owner.token, second.wsUrl);
    const filler = 'x'.repeat(20_000);
    const ids: string[] = [];

    const restWrites = (client: typeof second.client, name: string) =>
      pool(60, 6, async (i) => {
        const object = sticky(`${name} ${i}:${filler}`);
        const { results } = await client.apply(boardId, {
          ops: [{ op: 'create', object, createdBy: owner.id }],
          origin: 'test',
        });
        ids.push(results[0]!.id);
      });
    const wsWrites = (client: WsClient, name: string) =>
      pool(20, 1, async (i) => {
        ids.push(client.create(sticky(`${name} ${i}:${filler}`)));
        await client.acked();
      });

    await Promise.all([
      restWrites(stack.syncClient, 'first'),
      restWrites(second.client, 'second'),
      wsWrites(onFirst, 'ws first'),
      wsWrites(onSecond, 'ws second'),
    ]);
    onFirst.destroy();
    onSecond.destroy();
    await second.server.destroy();
    await stack.restartSync();

    await expectCompacted(boardId, 160);
    const loaded = await stack.objects(boardId, owner.token);
    expect(loaded.map((o) => o.id).sort()).toEqual(ids.sort());
  });
});
