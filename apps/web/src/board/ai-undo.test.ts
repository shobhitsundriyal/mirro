import { applyAiEdit, getAiEditsMap, getObjectsMap, listAiEdits, listObjects } from '@mirro/shared';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { AiUndo } from './ai-undo';
import { createShape, LOCAL_ORIGIN, moveObjects, undoAi } from './ops';

const JOBS = ['6f6c1a52-4a54-4d0e-9d0c-0c6a3b9a1e01', '6f6c1a52-4a54-4d0e-9d0c-0c6a3b9a1e02'];

function board({ start = true } = {}) {
  const doc = new Y.Doc();
  const undoManager = new Y.UndoManager([getObjectsMap(doc), getAiEditsMap(doc)], {
    trackedOrigins: new Set([LOCAL_ORIGIN]),
  });
  const aiUndo = new AiUndo(doc, undoManager, 'me');
  if (start) aiUndo.start();
  return { doc, undoManager, aiUndo };
}

/** What the server does: makes a frame, and moves a note into it if given one. */
function arrive(doc: Y.Doc, n = 0, { by = 'me', note }: { by?: string; note?: string } = {}) {
  const frame = `frame${n}`;
  applyAiEdit(
    doc,
    {
      jobId: JOBS[n]!,
      kind: 'cluster',
      requestedBy: { id: by, name: by },
      create: [
        { id: frame, object: { type: 'frame', x: 0, y: 0, w: 400, h: 300, text: `Group ${n}` } },
      ],
      move: note ? [{ id: note, x: 20, y: 40, parentId: frame }] : [],
    },
    'server',
  );
}

const ids = (doc: Y.Doc) => listObjects(doc).map((object) => object.id);
const undone = (doc: Y.Doc, n = 0) =>
  listAiEdits(doc).find((edit) => edit.jobId === JOBS[n])!.undone;
/** A separate undo step, as the board makes one. */
function add(doc: Y.Doc, undoManager: Y.UndoManager, x = 900) {
  undoManager.stopCapturing();
  const id = createShape(doc, 'rect', { x, y: 900 }, 'me');
  undoManager.stopCapturing();
  return id;
}

describe('AiUndo', () => {
  it('takes my AI edit back, brings it back, and can do so again', () => {
    const { doc, aiUndo } = board();
    arrive(doc);
    for (let round = 0; round < 2; round++) {
      aiUndo.undo();
      expect(undone(doc)).toBe(true);
      expect(ids(doc)).toEqual([]);
      aiUndo.redo();
      expect(undone(doc)).toBe(false);
      expect(ids(doc)).toEqual(['frame0']);
    }
  });

  it('keeps the order: later edits first, then the AI edit, then earlier ones, and back', () => {
    const { doc, undoManager, aiUndo } = board();
    const earlier = add(doc, undoManager, 600);
    arrive(doc);
    const later = add(doc, undoManager);
    const all = ids(doc);

    aiUndo.undo();
    expect(undone(doc)).toBe(false);
    expect(ids(doc)).not.toContain(later);
    aiUndo.undo();
    expect(ids(doc)).toEqual([earlier]);
    aiUndo.undo();
    expect(ids(doc)).toEqual([]);

    aiUndo.redo();
    expect(ids(doc)).toEqual([earlier]);
    aiUndo.redo();
    expect(undone(doc)).toBe(false);
    aiUndo.redo();
    expect([...ids(doc)].sort()).toEqual([...all].sort());
  });

  it('still redoes the AI edit after an earlier step was undone and redone', () => {
    const { doc, undoManager, aiUndo } = board();
    add(doc, undoManager);
    arrive(doc);
    aiUndo.undo();
    aiUndo.undo();
    aiUndo.redo();
    aiUndo.redo();
    expect(undone(doc)).toBe(false);
  });

  it('does not merge an edit made just after into the step before', () => {
    const { doc, aiUndo } = board();
    createShape(doc, 'rect', { x: 600, y: 900 }, 'me');
    arrive(doc);
    createShape(doc, 'rect', { x: 900, y: 900 }, 'me');
    aiUndo.undo();
    expect(undone(doc)).toBe(false);
    expect(ids(doc)).toHaveLength(2);
  });

  it('forgets the redo once something new is made', () => {
    const { doc, undoManager, aiUndo } = board();
    arrive(doc);
    aiUndo.undo();
    add(doc, undoManager);
    aiUndo.redo();
    expect(undone(doc)).toBe(true);
  });

  it('unwinds two AI edits newest first', () => {
    const { doc, aiUndo } = board();
    arrive(doc, 0);
    arrive(doc, 1);
    aiUndo.undo();
    expect([undone(doc, 0), undone(doc, 1)]).toEqual([false, true]);
    aiUndo.undo();
    expect([undone(doc, 0), undone(doc, 1)]).toEqual([true, true]);
    aiUndo.redo();
    expect([undone(doc, 0), undone(doc, 1)]).toEqual([false, true]);
    aiUndo.redo();
    expect([undone(doc, 0), undone(doc, 1)]).toEqual([false, false]);
  });

  it("never touches someone else's edit", () => {
    const { doc, undoManager, aiUndo } = board();
    const mine = add(doc, undoManager);
    arrive(doc, 0, { by: 'them' });
    aiUndo.undo();
    expect(undone(doc)).toBe(false);
    expect(ids(doc)).not.toContain(mine);
  });

  it('ignores the edits that were there when the board first synced', () => {
    const { doc, aiUndo } = board({ start: false });
    const listener = vi.fn();
    aiUndo.onArrive(listener);
    arrive(doc);
    aiUndo.start();
    aiUndo.undo();
    expect(undone(doc)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it('tells listeners of each new edit once, whoever asked', () => {
    const { doc, aiUndo } = board();
    const listener = vi.fn();
    aiUndo.onArrive(listener);
    arrive(doc, 0, { by: 'them' });
    undoAi(doc, JOBS[0]!);
    aiUndo.undo();
    expect(listener.mock.calls).toEqual([[JOBS[0]]]);
  });

  it('can reverse an Undo clicked in the panel, then take the edit back again', () => {
    const { doc, undoManager, aiUndo } = board();
    arrive(doc);
    undoManager.stopCapturing();
    expect(undoAi(doc, JOBS[0]!)).toBe(true);
    undoManager.stopCapturing();

    aiUndo.undo();
    expect(undone(doc)).toBe(false);
    expect(ids(doc)).toEqual(['frame0']);
    aiUndo.undo();
    expect(undone(doc)).toBe(true);
  });

  it('puts moved notes back, and the next Ctrl+Z goes on to my earlier edits', () => {
    const { doc, undoManager, aiUndo } = board();
    const note = createShape(doc, 'sticky', { x: 500, y: 500 }, 'me');
    undoManager.stopCapturing();
    const before = listObjects(doc);
    arrive(doc, 0, { note });

    aiUndo.undo();
    expect(listObjects(doc)).toEqual(before);
    aiUndo.undo();
    expect(ids(doc)).toEqual([]);
  });

  it('undoes one step at a time, never skipping to the creation of a note the AI moved', () => {
    const { doc, undoManager, aiUndo } = board();
    const note = add(doc, undoManager, 100);
    moveObjects(doc, [{ id: note, x: 500, y: 500 }]);
    undoManager.stopCapturing();
    arrive(doc, 0, { note });

    aiUndo.undo();
    expect(listObjects(doc).find((object) => object.id === note)).toMatchObject({ x: 500, y: 500 });
    // The AI wrote over that move, so it cannot be undone. The note must stay.
    aiUndo.undo();
    expect(ids(doc)).toEqual([note]);
    aiUndo.undo();
    expect(ids(doc)).toEqual([]);
  });

  it('stops listening when destroyed', () => {
    const { doc, aiUndo } = board();
    const listener = vi.fn();
    aiUndo.onArrive(listener);
    aiUndo.destroy();
    arrive(doc);
    moveObjects(doc, []);
    expect(listener).not.toHaveBeenCalled();
  });
});
