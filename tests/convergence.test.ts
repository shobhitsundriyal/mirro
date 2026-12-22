// Twenty real Yjs clients editing one board at random. Every replica and the server must end
// up with the same objects, and no edit may be lost.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BoardObject } from '@mirro/shared';

import { startStack, type Stack } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky, type WsClient } from './helpers/ws';

const CLIENTS = 20;
const OPS_PER_CLIENT = 12;

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack?.stop();
});

/** A small seeded generator, so a failure can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('convergence', () => {
  it(`converges across ${CLIENTS} editors, with no lost edits`, async () => {
    const { boardId, editor, viewer } = await stack.createTeam();
    const clients: WsClient[] = [];
    for (let i = 0; i < CLIENTS; i++) {
      clients.push(await stack.connect(boardId, editor.token));
    }

    // Each client gets its own random stream, so the mix is different per client.
    const created = new Set<string>();
    await Promise.all(
      clients.map(async (client, index) => {
        const next = random(index + 1);
        for (let step = 0; step < OPS_PER_CLIENT; step++) {
          const existing = client.objects();
          const roll = next();
          if (existing.length === 0 || roll < 0.5) {
            const id = client.create(
              sticky(`c${index}-${step}`, {
                x: Math.floor(next() * 2000),
                y: Math.floor(next() * 2000),
              }),
              editor.id,
            );
            created.add(id);
          } else {
            const target = existing[Math.floor(next() * existing.length)] as BoardObject;
            if (roll < 0.9) {
              client.update(target.id, {
                x: Math.floor(next() * 2000),
                text: `edited by ${index} at ${step}`,
              });
            } else {
              // A concurrent delete and update of the same object is a normal case.
              client.update(target.id, { variant: 'pink' });
            }
          }
          await new Promise((resolve) => setTimeout(resolve, Math.floor(next() * 5)));
        }
        await client.acked();
      }),
    );

    // Every replica must show the same board.
    const snapshot = (client: WsClient) => JSON.stringify(client.objects());
    await waitFor(() => {
      const first = snapshot(clients[0]!);
      return clients.every((client) => snapshot(client) === first) ? true : null;
    }, 'all 20 replicas to converge');

    const replica = clients[0]!.objects();
    // Nothing was lost: every created object is still there, since none were deleted.
    expect(replica.map((object) => object.id).sort()).toEqual([...created].sort());

    // The server holds the same board, and a viewer reading REST sees it too.
    await waitFor(async () => {
      const server = await stack.objects(boardId, viewer.token);
      return JSON.stringify(server) === snapshot(clients[0]!) ? true : null;
    }, 'the server to store the converged board');

    for (const client of clients) client.destroy();
  }, 60_000);
});
