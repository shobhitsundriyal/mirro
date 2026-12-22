// A REST write that lands while the document is being unloaded must not be lost.
import { setImmediate as tick, setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startStack, type Stack, type TestUser } from './helpers/stack';
import { sticky } from './helpers/ws';

let stack: Stack;
let owner: TestUser;
beforeAll(async () => {
  stack = await startStack({ debounceMs: 10 });
  owner = await stack.createUser();
});
afterAll(async () => {
  await stack?.stop();
});

/** Shifts one side against the other, to hit different points of the unload. */
async function offset(step: number) {
  if (step % 2) await sleep(step % 7);
  else for (let i = 0; i < step % 13; i++) await tick();
}

async function race(edit: boolean) {
  const boardId = await stack.createBoard(owner);
  const written: string[] = [];
  /** Each entry is one load of the board into the server's memory. */
  const loads = new Set<unknown>();

  for (let i = 0; i < 60; i++) {
    const client = await stack.connect(boardId, owner.token);
    loads.add(stack.sync.hocuspocus.documents.get(boardId));
    if (edit) {
      written.push(client.create(sticky(`ws ${i}`)));
      await client.acked();
    }
    const leaveFirst = i % 4 < 2;
    const leave = async () => {
      if (!leaveFirst) await offset(i);
      client.destroy();
    };
    const write = async () => {
      if (leaveFirst) await offset(i);
      written.push(await stack.postObject(boardId, owner.token, sticky(`rest ${i}`)));
    };
    await Promise.all(leaveFirst ? [leave(), write()] : [write(), leave()]);
  }

  // Without this the test could pass without ever unloading anything.
  expect(loads.size).toBeGreaterThan(10);
  const expected = [...written].sort();
  const live = await stack.objects(boardId, owner.token);
  expect(live.map((o) => o.id).sort()).toEqual(expected);
  await stack.restartSync();
  const loaded = await stack.objects(boardId, owner.token);
  expect(loaded.map((o) => o.id).sort()).toEqual(expected);
}

describe('unload race', () => {
  it('keeps every REST write that races the last client leaving', async () => {
    await race(false);
  });

  it('keeps every write when the leaving client had just edited', async () => {
    await race(true);
  });
});
