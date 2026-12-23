import { listObjects } from '@mirro/shared';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { createShape, LOCAL_ORIGIN, setFill } from './ops';

function board() {
  const doc = new Y.Doc();
  const undoManager = new Y.UndoManager(doc.getMap('objects'), {
    trackedOrigins: new Set([LOCAL_ORIGIN]),
  });
  return { doc, undoManager };
}

describe('createShape', () => {
  it('makes new notes lime and leaves other shapes on their default', () => {
    const { doc } = board();
    createShape(doc, 'sticky', { x: 0, y: 0 }, 'u1');
    createShape(doc, 'rect', { x: 300, y: 0 }, 'u1');
    expect(listObjects(doc)).toMatchObject([{ variant: 'lime' }, { variant: 'default' }]);
  });

  it('creates exactly the box it is given, in whole units', () => {
    const { doc } = board();
    createShape(doc, 'rect', { x: 10.4, y: -20.6, w: 33.2, h: 250.7 }, 'u1');
    expect(listObjects(doc)).toMatchObject([{ x: 10, y: -21, w: 33, h: 251 }]);
  });

  it('adopts the loose items a dragged frame covers, and is undone in one step', () => {
    const { doc, undoManager } = board();
    const note = createShape(doc, 'sticky', { x: 500, y: 500 }, 'u1');
    undoManager.stopCapturing();
    const earlier = listObjects(doc);

    const frame = createShape(doc, 'frame', { x: 0, y: 0, w: 900, h: 700 }, 'u1');
    expect(listObjects(doc).find((object) => object.id === note)?.parentId).toBe(frame);

    undoManager.undo();
    expect(listObjects(doc)).toEqual(earlier);
  });
});

describe('createShape with a variant', () => {
  it('stores it for a click and for a box, and is undone in one step', () => {
    const { doc, undoManager } = board();
    createShape(doc, 'rect', { x: 0, y: 0 }, 'u1', 'diamond');
    undoManager.stopCapturing();
    const earlier = listObjects(doc);

    createShape(doc, 'ellipse', { x: 300, y: 0, w: 90, h: 40 }, 'u1', 'actor');
    expect(listObjects(doc)).toMatchObject([
      { variant: 'diamond', w: 160, h: 100 },
      { variant: 'actor', w: 90, h: 40 },
    ]);

    undoManager.undo();
    expect(listObjects(doc)).toEqual(earlier);
  });

  it('gives a clicked circle and person their own size, centred on the click', () => {
    const { doc } = board();
    createShape(doc, 'ellipse', { x: 0, y: 0 }, 'u1', 'circle');
    createShape(doc, 'ellipse', { x: 300, y: 0 }, 'u1', 'actor');
    expect(listObjects(doc)).toMatchObject([
      { variant: 'circle', x: -50, y: -50, w: 100, h: 100 },
      { variant: 'actor', x: 270, y: -55, w: 60, h: 110 },
    ]);
  });
});

describe('setFill', () => {
  it('fills several shapes, and is undone in one step', () => {
    const { doc, undoManager } = board();
    const ids = [
      createShape(doc, 'rect', { x: 0, y: 0 }, 'u1'),
      createShape(doc, 'ellipse', { x: 300, y: 0 }, 'u1'),
    ];
    undoManager.stopCapturing();
    const earlier = listObjects(doc);

    setFill(doc, ids, '#dc262673');
    expect(listObjects(doc).map((object) => object.fill)).toEqual(['#dc262673', '#dc262673']);

    undoManager.undo();
    expect(listObjects(doc)).toEqual(earlier);
  });
});
