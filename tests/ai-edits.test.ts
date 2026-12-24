// An AI edit on the real sync server: seen live, undone by any editor, and applied only once.
import { randomUUID } from 'node:crypto';
import {
  getAiEditsMap,
  listAiEdits,
  undoAiEdit,
  type AiEditRequest,
  type AiJob,
} from '@mirro/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startStack, type Stack } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky, type WsClient } from './helpers/ws';

let stack: Stack;
beforeAll(async () => {
  stack = await startStack();
});
afterAll(async () => {
  await stack?.stop();
});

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

async function setUp() {
  const team = await stack.createTeam();
  const noteId = await stack.postObject(team.boardId, team.owner.token, sticky('idea'));
  const frameId = randomUUID();
  const edit: AiEditRequest = {
    jobId: randomUUID(),
    kind: 'cluster',
    requestedBy: { id: team.owner.id, name: 'Owner' },
    create: [{ id: frameId, object: { ...sticky('Theme'), type: 'frame' } }],
    move: [{ id: noteId, x: 400, y: 500, parentId: frameId }],
  };
  return { ...team, noteId, frameId, edit };
}

describe('AI edits', () => {
  it('appears live, and another editor can undo it', async () => {
    const { boardId, owner, editor, noteId, frameId, edit } = await setUp();
    const requester = await stack.connect(boardId, owner.token);
    const other = await stack.connect(boardId, editor.token);

    expect(await stack.syncClient.applyAiEdit(boardId, edit)).toEqual({ applied: true });
    await waitFor(() => other.get(frameId) && listAiEdits(other.doc).length, 'the edit');
    expect(other.get(noteId)).toMatchObject({ x: 400, y: 500, parentId: frameId });
    expect(other.get(frameId)?.createdBy).toBe(owner.id);

    expect(undoAiEdit(other.doc, edit.jobId, 'undo')).toBe(true);
    await waitFor(() => !requester.get(frameId), 'the undo');
    expect(requester.get(noteId)).toMatchObject({ x: 10, y: 20, parentId: null });
    expect(listAiEdits(requester.doc)).toMatchObject([{ undone: true }]);
  });

  it("does not pass on a viewer's undo", async () => {
    const { boardId, owner, viewer, noteId, frameId, edit } = await setUp();
    const requester = await stack.connect(boardId, owner.token);
    const reader = await stack.connect(boardId, viewer.token);
    await stack.syncClient.applyAiEdit(boardId, edit);
    await waitFor(() => listAiEdits(reader.doc).length, 'the edit');

    expect(undoAiEdit(reader.doc, edit.jobId, 'undo')).toBe(true);
    await awarenessBarrier(reader, requester);

    expect(requester.get(noteId)).toMatchObject({ x: 400, parentId: frameId });
    expect(listAiEdits(requester.doc)).toMatchObject([{ undone: false }]);
    expect((await stack.objects(boardId, owner.token)).map((o) => o.id)).toContain(frameId);
  });

  it('applies a job once, also after a restart', async () => {
    const { boardId, owner, noteId, edit } = await setUp();
    await stack.syncClient.applyAiEdit(boardId, edit);
    expect(await stack.syncClient.applyAiEdit(boardId, edit)).toEqual({ applied: false });

    await stack.restartSync();

    expect(await stack.syncClient.applyAiEdit(boardId, edit)).toEqual({ applied: false });
    expect(await stack.objects(boardId, owner.token)).toHaveLength(2);
    expect((await stack.storedObjects(boardId)).find((o) => o.id === noteId)?.x).toBe(400);
    const client = await stack.connect(boardId, owner.token);
    expect(getAiEditsMap(client.doc).has(edit.jobId)).toBe(true);
    client.destroy();
  });

  it('tells editors about a job, but not viewers', async () => {
    const { boardId, editor, viewer } = await setUp();
    const writer = await stack.connect(boardId, editor.token);
    const reader = await stack.connect(boardId, viewer.token);
    const job: AiJob = {
      id: randomUUID(),
      kind: 'summary',
      status: 'running',
      progress: 40,
      error: null,
      requestedBy: null,
      createdAt: new Date().toISOString(),
    };

    await stack.syncClient.aiJobChanged(boardId, job);
    // Sent to everyone, after the job message, so the viewer would have had it by now.
    await stack.syncClient.commentsChanged(boardId, []);
    await waitFor(() => reader.messages.some((m) => m.type === 'comments'), 'the later message');

    await waitFor(() => writer.messages.some((m) => m.type === 'ai-job'), 'the job');
    expect(writer.messages).toContainEqual({ type: 'ai-job', job });
    expect(reader.messages.map((m) => m.type)).not.toContain('ai-job');
  });
});
