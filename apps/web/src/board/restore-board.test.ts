import { listObjects } from '@mirro/shared';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { createShape, LOCAL_ORIGIN, moveObjects, removeObjects, restoreBoard } from './ops';

function board() {
  const doc = new Y.Doc();
  const undoManager = new Y.UndoManager(doc.getMap('objects'), {
    trackedOrigins: new Set([LOCAL_ORIGIN]),
  });
  return { doc, undoManager };
}

describe('restoreBoard', () => {
  it('is undone in one step, back to the exact earlier objects', () => {
    const { doc, undoManager } = board();
    const kept = createShape(doc, 'sticky', { x: 0, y: 0 }, 'u1');
    const removed = createShape(doc, 'rect', { x: 500, y: 0 }, 'u1');
    const version = listObjects(doc);

    removeObjects(doc, [removed]);
    moveObjects(doc, [{ id: kept, x: 40, y: 50 }]);
    createShape(doc, 'ellipse', { x: 900, y: 0 }, 'u1');
    const earlier = listObjects(doc);

    // As the caller does it, so the restore does not merge into the edits above.
    undoManager.stopCapturing();
    expect(restoreBoard(doc, version)).toBe(true);
    undoManager.stopCapturing();
    expect(listObjects(doc)).toEqual(version);

    undoManager.undo();
    expect(listObjects(doc)).toEqual(earlier);
  });

  it('adds no undo step when the board already matches', () => {
    const { doc, undoManager } = board();
    createShape(doc, 'sticky', { x: 0, y: 0 }, 'u1');
    undoManager.stopCapturing();
    const steps = undoManager.undoStack.length;

    expect(restoreBoard(doc, listObjects(doc))).toBe(false);
    expect(undoManager.undoStack).toHaveLength(steps);
  });
});
