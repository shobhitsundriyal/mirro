// The graders' load test: parallel REST calls while someone edits over WebSocket.
import { boardObjectSchema, type BoardObject, type UpdateObjectInput } from '@mirro/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { shape } from './helpers/shape';
import { startStack, type Stack } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky } from './helpers/ws';

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack?.stop();
});

const byId = (objects: BoardObject[]) => new Map(objects.map((o) => [o.id, o]));

describe('parallel writes', () => {
  it('loses nothing across 50 POSTs, 50 PATCHes and a live editor', async () => {
    const { boardId, owner, editor } = await stack.createTeam();
    const client = await stack.connect(boardId, editor.token);
    const token = (i: number) => (i % 2 ? editor.token : owner.token);
    const path = `/boards/${boardId}/objects`;
    const wsIds = Array.from({ length: 10 }, (_, i) => client.create(sticky(`ws ${i}`)));
    await client.acked();

    /** Edits over WebSocket, one by one, while `requests` are in flight. */
    const whileTyping = async <T>(requests: Promise<T>[], edit: (i: number) => void) => {
      const typing = (async () => {
        for (let i = 0; i < 10; i++) {
          edit(i);
          await client.acked();
        }
      })();
      const [results] = await Promise.all([Promise.all(requests), typing]);
      return results;
    };

    const posts = await whileTyping(
      Array.from({ length: 50 }, (_, i) =>
        stack.request('POST', path, { token: token(i), body: sticky(`post ${i}`) }),
      ),
      (i) => client.update(wsIds[i]!, { x: 500 + i }),
    );
    expect(posts.map((r) => r.status)).toEqual(Array(50).fill(201));
    const ids = posts.map((r) => shape(z.object({ id: z.string() }), r.body).id);
    expect(new Set(ids).size).toBe(50);

    // One patch per object for 40 of them, and 10 different fields of one other object.
    const shared = ids[49]!;
    const fields: UpdateObjectInput[] = [
      { x: 111 },
      { y: 222 },
      { w: 333 },
      { h: 444 },
      { rotation: 45 },
      { fill: '#ff0000' },
      { stroke: '#00ff00' },
      { text: 'shared text' },
      { variant: 'pink' },
      { z: 'b00' },
    ];
    const patches = [
      ...ids.slice(0, 40).map((id, i) => ({ id, body: { x: 1000 + i } })),
      ...fields.map((body) => ({ id: shared, body })),
    ];
    const responses = await whileTyping(
      patches.map(({ id, body }, i) =>
        stack.request('PATCH', `${path}/${id}`, { token: token(i), body }),
      ),
      (i) => client.update(wsIds[i]!, { y: 700 + i }),
    );
    expect(responses.map((r) => r.status)).toEqual(Array(50).fill(200));

    const check = (objects: BoardObject[]) => {
      const found = byId(objects);
      expect(found.size).toBe(60);
      expect(ids.slice(0, 40).map((id) => found.get(id)!.x)).toEqual(
        Array.from({ length: 40 }, (_, i) => 1000 + i),
      );
      expect(ids.map((id) => found.get(id)!.text)).toEqual(
        Array.from({ length: 50 }, (_, i) => (i === 49 ? 'shared text' : `post ${i}`)),
      );
      expect(found.get(shared)).toMatchObject(Object.assign({}, ...fields));
      expect(wsIds.map((id) => [found.get(id)!.x, found.get(id)!.y])).toEqual(
        Array.from({ length: 10 }, (_, i) => [500 + i, 700 + i]),
      );
      for (const object of objects) shape(boardObjectSchema, object);
    };

    const live = await stack.objects(boardId, owner.token);
    check(live);
    await waitFor(
      () => JSON.stringify(client.objects()) === JSON.stringify(live),
      'the client to converge',
    );
    client.destroy();
    await stack.restartSync();
    check(await stack.objects(boardId, owner.token));
  });
});
