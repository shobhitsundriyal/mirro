// REST and WebSocket see the same live document.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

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

describe('live updates', () => {
  it('shows a REST create and patch to a connected viewer', async () => {
    const { boardId, editor, viewer } = await stack.createTeam();
    const client = await stack.connect(boardId, viewer.token);

    const id = await stack.postObject(boardId, editor.token, sticky('from REST'));
    const created = await waitFor(() => client.get(id), 'the created object');
    expect(created).toMatchObject({ text: 'from REST', createdBy: editor.id });

    await stack.ok(z.unknown(), 'PATCH', `/boards/${boardId}/objects/${id}`, {
      token: editor.token,
      body: { x: 321, text: 'patched' },
    });
    await waitFor(() => client.get(id)?.x === 321, 'the patch');
    expect(client.get(id)?.text).toBe('patched');
    client.destroy();
  });

  it('shows a WebSocket edit in GET objects', async () => {
    const { boardId, editor, viewer } = await stack.createTeam();
    const client = await stack.connect(boardId, editor.token);

    const id = client.create(sticky('from WS'), editor.id);
    await client.acked();
    expect(await stack.objects(boardId, viewer.token)).toEqual([client.get(id)]);

    client.update(id, { text: 'edited over WS', y: 7 });
    await client.acked();
    expect(await stack.objects(boardId, viewer.token)).toEqual([client.get(id)]);
    client.destroy();
  });
});
