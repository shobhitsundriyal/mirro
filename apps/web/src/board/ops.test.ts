import { boundsOf, listObjects, type BoardObject } from '@mirro/shared';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { addTemplate, createConnector, createShape, LOCAL_ORIGIN, setFill } from './ops';
import { TEMPLATES, templateSize } from './templates';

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

const boundsIn = (objects: BoardObject[]) => objects.map((object) => boundsOf(object)!);

const meet = (a: ReturnType<typeof boundsIn>[number], b: ReturnType<typeof boundsIn>[number]) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe.each(TEMPLATES)('addTemplate with $name', (template) => {
  const count = template.frames.reduce((sum, frame) => sum + 1 + frame.items.length, 0);
  const { w, h } = templateSize(template);

  it('adds every object, stuck inside its frame, centred on an empty board', () => {
    const { doc } = board();
    const frames = addTemplate(doc, template, { x: 100, y: 50 }, 'u1');

    const objects = listObjects(doc);
    expect(objects).toHaveLength(count);
    const byId = new Map(objects.map((object) => [object.id, object]));
    expect(objects.filter((o) => o.type === 'frame').map((o) => o.id)).toEqual(
      expect.arrayContaining(frames),
    );
    for (const object of objects) {
      if (object.type === 'frame') continue;
      expect(frames).toContain(object.parentId);
      const frame = byId.get(object.parentId!)!;
      expect(object.x).toBeGreaterThanOrEqual(frame.x);
      expect(object.y).toBeGreaterThanOrEqual(frame.y);
      expect(object.x + object.w).toBeLessThanOrEqual(frame.x + frame.w);
      expect(object.y + object.h).toBeLessThanOrEqual(frame.y + frame.h);
    }
    expect(Math.min(...objects.map((o) => o.x))).toBe(Math.round(100 - w / 2));
    expect(Math.min(...objects.map((o) => o.y))).toBe(Math.round(50 - h / 2));
  });

  it('is one update, undone in one step, leaving earlier work alone', () => {
    const { doc, undoManager } = board();
    const note = createShape(doc, 'sticky', { x: 0, y: 0 }, 'u1');
    undoManager.stopCapturing();
    setFill(doc, [createShape(doc, 'rect', { x: 500, y: 0 }, 'u1')], '#ff0000');
    undoManager.stopCapturing();
    const earlier = listObjects(doc);
    let updates = 0;
    doc.on('update', () => updates++);

    addTemplate(doc, template, { x: 0, y: 0 }, 'u1');
    expect(updates).toBe(1);

    undoManager.undo();
    expect(listObjects(doc)).toEqual(earlier);
    expect(earlier.map((object) => object.id)).toContain(note);
  });

  it('goes beside what is already at the point', () => {
    const { doc } = board();
    createShape(doc, 'sticky', { x: 0, y: 0 }, 'u1');
    const old = listObjects(doc);
    addTemplate(doc, template, { x: 0, y: 0 }, 'u1');

    const added = listObjects(doc).filter((object) => object.id !== old[0]!.id);
    for (const box of boundsIn(added)) expect(meet(box, boundsIn(old)[0]!)).toBe(false);
  });

  it('avoids a line that only passes through the place', () => {
    const { doc } = board();
    const from = createShape(doc, 'rect', { x: -5000, y: 0 }, 'u1');
    const to = createShape(doc, 'rect', { x: 5000, y: 0 }, 'u1');
    createConnector(
      doc,
      { objectId: from, anchor: 'right' },
      { objectId: to, anchor: 'left' },
      { x: 0, y: 0 },
      'u1',
    );
    const frames = addTemplate(doc, template, { x: 0, y: 0 }, 'u1');

    const made = listObjects(doc).filter((object) => frames.includes(object.id));
    // Right of the far shape.
    for (const frame of made) expect(frame.x).toBeGreaterThan(5000);
  });
});
