import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  createObject,
  deleteObject,
  getObjectsMap,
  InvalidObjectError,
  listObjects,
  reorderObjects,
  updateObject,
} from './board';
import type { CreateObjectInput } from './objects';

const input: CreateObjectInput = { type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'hello' };
const meta = { createdBy: 'user-1', origin: 'test' };

function sync(a: Y.Doc, b: Y.Doc): void {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, fromA);
  Y.applyUpdate(a, fromB);
}

function pair(text = input.text) {
  const a = new Y.Doc();
  const b = new Y.Doc();
  const id = createObject(a, { ...input, text }, meta);
  sync(a, b);
  return { a, b, id };
}

describe('board helpers', () => {
  it('creates, updates, lists and deletes', () => {
    const doc = new Y.Doc();
    const first = createObject(doc, input, meta);
    const second = createObject(doc, input, { ...meta, id: 'second' });
    expect(second).toBe('second');
    expect(listObjects(doc).map((o) => o.id)).toEqual([first, second]);

    expect(updateObject(doc, first, { x: 42 }, 'test')).toBe(true);
    expect(listObjects(doc)[0]).toMatchObject({ x: 42, y: 0, text: 'hello', variant: 'default' });
    expect(getObjectsMap(doc).get(first)?.get('text')).toBeInstanceOf(Y.Text);

    expect(deleteObject(doc, first, 'test')).toBe(true);
    expect(deleteObject(doc, first, 'test')).toBe(false);
    expect(updateObject(doc, first, { x: 1 }, 'test')).toBe(false);
    expect(listObjects(doc).map((o) => o.id)).toEqual([second]);
  });

  it('uses one transaction with the given origin, and none for a no-op', () => {
    const doc = new Y.Doc();
    const origins: unknown[] = [];
    doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin));
    const id = createObject(doc, input, { ...meta, origin: 'create' });
    updateObject(doc, id, { x: 1, text: 'bye' }, 'update');
    updateObject(doc, id, { x: 1, text: 'bye' }, 'noop');
    expect(origins).toEqual(['create', 'update']);
  });

  it('rejects invalid writes and leaves the object alone', () => {
    const doc = new Y.Doc();
    const id = createObject(doc, input, meta);
    expect(() => updateObject(doc, id, { variant: 'diamond' }, 'test')).toThrow(InvalidObjectError);
    expect(() => createObject(doc, input, { ...meta, id })).toThrow(InvalidObjectError);
    expect(listObjects(doc)).toHaveLength(1);
  });

  it('skips unreadable objects', () => {
    const doc = new Y.Doc();
    createObject(doc, input, meta);
    getObjectsMap(doc).set('broken', new Y.Map([['id', 'broken']]));
    expect(listObjects(doc)).toHaveLength(1);
  });

  it('keeps concurrent edits to different fields', () => {
    const { a, b, id } = pair();
    updateObject(a, id, { x: 10 }, 'a');
    updateObject(b, id, { fill: '#f00' }, 'b');
    sync(a, b);
    expect(listObjects(a)[0]).toMatchObject({ x: 10, fill: '#f00' });
    expect(listObjects(b)).toEqual(listObjects(a));
  });

  it('merges concurrent text edits', () => {
    const { a, b, id } = pair('the fox');
    updateObject(a, id, { text: 'the quick fox' }, 'a');
    updateObject(b, id, { text: 'the fox jumps' }, 'b');
    sync(a, b);
    expect(listObjects(a)[0]?.text).toBe('the quick fox jumps');
    expect(listObjects(b)[0]?.text).toBe('the quick fox jumps');
  });

  it.each([
    ['a😀b', 'a😁b'],
    ['😀', '🨀'],
    ['aa', 'aaa'],
    ['abc', ''],
  ])('edits %s into %s', (before, after) => {
    const doc = new Y.Doc();
    const id = createObject(doc, { ...input, text: before }, meta);
    updateObject(doc, id, { text: after }, 'test');
    expect(listObjects(doc)[0]?.text).toBe(after);
  });

  it('converges when two clients pick the same z', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    createObject(a, input, { ...meta, id: 'b-object' });
    createObject(b, input, { ...meta, id: 'a-object' });
    sync(a, b);
    const [first, second] = listObjects(a);
    expect(first?.z).toBe(second?.z);
    expect(listObjects(a).map((o) => o.id)).toEqual(['a-object', 'b-object']);
    expect(listObjects(b).map((o) => o.id)).toEqual(['a-object', 'b-object']);

    const top = createObject(a, input, meta);
    expect(listObjects(a).at(-1)?.id).toBe(top);
  });
});

describe('points', () => {
  it('stores them only when given, and still lists objects without them', () => {
    const doc = new Y.Doc();
    const points = [0, 0, 1, 1];
    createObject(doc, { ...input, type: 'draw', points }, { ...meta, id: 'stroke' });
    createObject(doc, input, { ...meta, id: 'old' });
    expect(getObjectsMap(doc).get('old')?.has('points')).toBe(false);
    const [stroke, old] = listObjects(doc);
    expect(stroke?.points).toEqual(points);
    expect(old?.id).toBe('old');
  });
});

describe('reorderObjects', () => {
  /** Boxes of 100 by 100 at the given x, created back to front. */
  function board(...items: [string, number, string?, CreateObjectInput['type']?][]) {
    const doc = new Y.Doc();
    for (const [id, x, z, type] of items) {
      createObject(doc, { ...input, type: type ?? 'rect', x, ...(z && { z }) }, { ...meta, id });
    }
    return doc;
  }
  const order = (doc: Y.Doc) =>
    listObjects(doc)
      .map((o) => o.id)
      .join('');

  it('sends to the front and back, keeping the relative order of the selection', () => {
    const doc = board(['a', 0], ['b', 0], ['c', 0], ['d', 0]);
    expect(reorderObjects(doc, ['c', 'a'], 'front', 'test')).toBe(true);
    expect(order(doc)).toBe('bdac');
    reorderObjects(doc, ['c', 'd'], 'back', 'test');
    expect(order(doc)).toBe('dcba');
  });

  it('steps past the nearest overlapping object only', () => {
    const doc = board(['a', 0], ['b', 500], ['c', 50], ['d', 60]);
    reorderObjects(doc, ['a'], 'forward', 'test');
    expect(order(doc)).toBe('bcad');
    reorderObjects(doc, ['d'], 'backward', 'test');
    expect(order(doc)).toBe('bcda');
    expect(reorderObjects(doc, ['b'], 'forward', 'test')).toBe(false);
  });

  it('moves a multi-selection together', () => {
    const doc = board(['a', 0], ['b', 0], ['c', 0], ['d', 0]);
    reorderObjects(doc, ['a', 'b'], 'forward', 'test');
    expect(order(doc)).toBe('cabd');
    reorderObjects(doc, ['a', 'b'], 'backward', 'test');
    expect(order(doc)).toBe('abcd');
  });

  it('treats a connector as overlapping everything', () => {
    const doc = board(['a', 0], ['c', 900, undefined, 'connector']);
    reorderObjects(doc, ['a'], 'forward', 'test');
    expect(order(doc)).toBe('ca');
  });

  it('keeps frames in a stack of their own', () => {
    const frame = 'frame' as const;
    const doc = board(['f', 0, undefined, frame], ['a', 0], ['g', 0, undefined, frame], ['b', 0]);
    const before = listObjects(doc).filter((o) => o.type !== 'frame');
    reorderObjects(doc, ['f'], 'front', 'test');
    const after = listObjects(doc);
    expect(after.filter((o) => o.type === 'frame').map((o) => o.id)).toEqual(['g', 'f']);
    expect(after.filter((o) => o.type !== 'frame')).toEqual(before);
  });

  it.each(['front', 'back', 'forward', 'backward'] as const)('handles equal z: %s', (way) => {
    const doc = board(['a', 0, 'a1'], ['b', 0, 'a1'], ['c', 0, 'a1'], ['d', 0, 'a1']);
    reorderObjects(doc, ['b'], way, 'test');
    expect(order(doc)).toBe(
      { front: 'acdb', back: 'bacd', forward: 'acbd', backward: 'bacd' }[way],
    );
  });

  it('re-keys around invalid keys', () => {
    const doc = board(['a', 0, '!'], ['b', 0, 'a1'], ['c', 0, '~~']);
    reorderObjects(doc, ['a'], 'forward', 'test');
    expect(order(doc)).toBe('bac');
    reorderObjects(doc, ['c'], 'back', 'test');
    expect(order(doc)).toBe('cba');
  });

  it('writes nothing when the order would not change', () => {
    const doc = board(['a', 0], ['b', 0]);
    let updates = 0;
    doc.on('update', () => updates++);
    expect(reorderObjects(doc, ['b'], 'front', 'test')).toBe(false);
    expect(reorderObjects(doc, ['a'], 'back', 'test')).toBe(false);
    expect(reorderObjects(doc, ['a', 'b'], 'forward', 'test')).toBe(false);
    expect(reorderObjects(doc, [], 'front', 'test')).toBe(false);
    expect(updates).toBe(0);
  });
});
