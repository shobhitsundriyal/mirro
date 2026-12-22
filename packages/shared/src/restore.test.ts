import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import {
  createObject,
  decodeBoardState,
  deleteObject,
  getObjectsMap,
  InvalidObjectError,
  listObjects,
  restoreObjects,
  updateObject,
} from './board';
import type { CreateObjectInput } from './objects';

const meta = { createdBy: 'user-1', origin: 'test' };
const sticky = (text = 'hello'): CreateObjectInput => ({
  type: 'sticky',
  x: 0,
  y: 0,
  w: 100,
  h: 100,
  text,
});

function sync(a: Y.Doc, b: Y.Doc): void {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, fromA);
  Y.applyUpdate(a, fromB);
}

/** A board with one of each tricky kind of field, and the version taken of it. */
function board() {
  const doc = new Y.Doc();
  const frame = createObject(doc, { ...sticky('Frame'), type: 'frame' }, meta);
  const note = createObject(doc, { ...sticky(), parentId: frame }, meta);
  const stroke = createObject(doc, { ...sticky(''), type: 'draw', points: [0, 0, 1, 1] }, meta);
  const link = createObject(
    doc,
    {
      ...sticky(''),
      type: 'connector',
      from: { objectId: note, anchor: 'top' },
      to: { objectId: frame, anchor: 'left' },
    },
    meta,
  );
  const version = decodeBoardState(Y.encodeStateAsUpdate(doc));
  return { doc, version, frame, note, stroke, link };
}

function messUp({ doc, note, stroke, link, frame }: ReturnType<typeof board>): string {
  deleteObject(doc, stroke, 'test');
  updateObject(doc, note, { x: 500, text: 'help lo!', parentId: null, fill: 'red' }, 'test');
  updateObject(doc, link, { from: { objectId: frame, anchor: 'bottom' }, to: null }, 'test');
  return createObject(doc, sticky('added later'), meta);
}

const updatesOf = (doc: Y.Doc) => {
  const listener = vi.fn();
  doc.on('update', listener);
  return listener;
};

describe('decodeBoardState', () => {
  it('reads the objects of an encoded state', () => {
    const { doc, version } = board();
    expect(version).toEqual(listObjects(doc));
    expect(version).toHaveLength(4);
  });
});

describe('restoreObjects', () => {
  it('brings back additions, deletions and changes in one transaction', () => {
    const scene = board();
    const added = messUp(scene);
    const updates = updatesOf(scene.doc);

    expect(restoreObjects(scene.doc, scene.version, 'restore')).toBe(true);

    expect(listObjects(scene.doc)).toEqual(scene.version);
    expect(getObjectsMap(scene.doc).has(added)).toBe(false);
    expect(updates).toHaveBeenCalledTimes(1);
  });

  it('does nothing, and emits nothing, when nothing differs', () => {
    const { doc, version } = board();
    const updates = updatesOf(doc);
    expect(restoreObjects(doc, structuredClone(version), 'restore')).toBe(false);
    expect(updates).not.toHaveBeenCalled();
  });

  it('keeps the Y.Text and writes only the fields that differ', () => {
    const { doc, version, note } = board();
    const object = getObjectsMap(doc).get(note)!;
    const text = object.get('text');
    updateObject(doc, note, { x: 9, text: 'hello there' }, 'test');
    const changed: string[] = [];
    object.observe((event) => changed.push(...event.keysChanged));

    restoreObjects(doc, version, 'restore');

    expect(changed).toEqual(['x']);
    expect(getObjectsMap(doc).get(note)).toBe(object);
    expect(object.get('text')).toBe(text);
    expect(String(text)).toBe('hello');
  });

  it('removes fields and entries the version does not have', () => {
    const { doc, version, note } = board();
    const objects = getObjectsMap(doc);
    objects.get(note)!.set('points', [0, 0]);
    objects.set('junk', new Y.Map([['id', 'junk']]));
    objects.set('scalar', 'junk' as never);

    restoreObjects(doc, version, 'restore');

    expect(objects.get(note)!.has('points')).toBe(false);
    expect([...objects.keys()].sort()).toEqual(version.map((o) => o.id).sort());
  });

  it('replaces an entry whose type differs or that is not a map', () => {
    const { doc, version, note, stroke } = board();
    const objects = getObjectsMap(doc);
    objects.get(note)!.set('type', 'rect');
    objects.set(stroke, 'broken' as never);

    restoreObjects(doc, version, 'restore');

    expect(listObjects(doc)).toEqual(version);
  });

  it('rejects an invalid target before changing anything', () => {
    const { doc, version } = board();
    const updates = updatesOf(doc);
    const target = [{ ...version[0]!, w: -1 }];
    expect(() => restoreObjects(doc, target, 'restore')).toThrow(InvalidObjectError);
    expect(updates).not.toHaveBeenCalled();
  });

  it('is one undo step that leaves another client’s later edit alone', () => {
    const scene = board();
    const added = messUp(scene);
    const other = new Y.Doc();
    const bystander = createObject(scene.doc, sticky('bystander'), meta);
    scene.version.push(listObjects(scene.doc).find((o) => o.id === bystander)!);
    sync(scene.doc, other);
    const before = listObjects(scene.doc);
    const undo = new Y.UndoManager(getObjectsMap(scene.doc), {
      trackedOrigins: new Set(['restore']),
    });

    restoreObjects(scene.doc, scene.version, 'restore');
    sync(scene.doc, other);
    updateObject(other, bystander, { x: 77 }, 'test');
    sync(scene.doc, other);
    undo.undo();

    expect(undo.undoStack).toHaveLength(0);
    expect(listObjects(scene.doc)).toEqual(
      before.map((o) => (o.id === bystander ? { ...o, x: 77 } : o)),
    );
    expect(getObjectsMap(scene.doc).has(added)).toBe(true);
  });

  it('converges with a concurrent edit from another client', () => {
    const scene = board();
    messUp(scene);
    const other = new Y.Doc();
    sync(scene.doc, other);
    const { doc, note, version } = scene;

    restoreObjects(doc, version, 'restore');
    updateObject(other, note, { text: 'Oh, help lo!', y: 33 }, 'test');
    sync(doc, other);

    expect(listObjects(doc)).toEqual(listObjects(other));
    const merged = listObjects(doc).find((o) => o.id === note)!;
    expect(merged.text).toBe('Oh, hello');
    expect(merged.y).toBe(33);
  });
});
