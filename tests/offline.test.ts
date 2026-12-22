// A client that edits while disconnected merges with the live board when it reconnects.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

describe('offline edits', () => {
  it('merges edits made offline with edits made online, on reconnect', async () => {
    const { boardId, editor, viewer } = await stack.createTeam();
    const offline = await stack.connect(boardId, editor.token);
    const online = await stack.connect(boardId, editor.token);

    const id = offline.create(sticky('before'), editor.id);
    await offline.acked();
    await waitFor(() => online.get(id), 'the sticky to reach the online client');

    offline.provider.disconnect();

    // Offline: a change to one field of an existing object, and a new object.
    offline.update(id, { text: 'typed offline' });
    const madeOffline = offline.create(sticky('made offline'), editor.id);

    // Online: a different field of the same object changes meanwhile.
    online.update(id, { x: 555 });
    await online.acked();

    offline.provider.connect();
    await offline.acked();

    await waitFor(
      () => offline.get(id)?.x === 555 && online.get(madeOffline) !== undefined,
      'the offline edits to merge with the online ones',
    );

    expect(online.get(id)).toMatchObject({ text: 'typed offline', x: 555 });
    expect(offline.get(id)).toMatchObject({ text: 'typed offline', x: 555 });
    expect(await stack.objects(boardId, viewer.token)).toEqual(online.objects());

    offline.destroy();
    online.destroy();
  });
});
