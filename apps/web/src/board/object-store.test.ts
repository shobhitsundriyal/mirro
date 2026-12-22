import {
  createObject,
  deleteObject,
  getObjectsMap,
  listObjects,
  updateObject,
  type BoardObject,
} from '@mirro/shared';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { createObjectStore } from './object-store';

const meta = { createdBy: 'test', origin: 'test' };
const box = { x: 0, y: 0, w: 10, h: 10, text: '' };

function add(doc: Y.Doc, z?: string): string {
  return createObject(doc, { type: 'rect', ...box, ...(z && { z }) }, meta);
}

const byId = (objects: BoardObject[]) => new Map(objects.map((object) => [object.id, object]));

describe('object store', () => {
  it('reads what the doc already holds, and returns the same list while nothing changes', () => {
    const doc = new Y.Doc();
    add(doc);
    const store = createObjectStore(doc);
    const first = store.snapshot();
    expect(first).toEqual(listObjects(doc));
    expect(store.snapshot()).toBe(first);
  });

  it('keeps the identity of unchanged objects, through field and text edits', () => {
    const doc = new Y.Doc();
    const [a, b, c] = [add(doc), add(doc), add(doc)];
    const onChange = vi.fn();
    const store = createObjectStore(doc, onChange);
    const before = byId(store.snapshot());

    updateObject(doc, a, { x: 5 }, 'test');
    // A change inside the object's Y.Text, as typing makes.
    (getObjectsMap(doc).get(b)!.get('text') as Y.Text).insert(0, 'hi');
    const after = byId(store.snapshot());

    expect(onChange).toHaveBeenCalled();
    expect(after.get(a)).not.toBe(before.get(a));
    expect(after.get(a)!.x).toBe(5);
    expect(after.get(b)!.text).toBe('hi');
    expect(after.get(c)).toBe(before.get(c));
  });

  it('drops deleted and invalid objects, and takes them back once valid', () => {
    const doc = new Y.Doc();
    const [a, b] = [add(doc), add(doc)];
    const store = createObjectStore(doc);
    store.snapshot();

    getObjectsMap(doc).get(a)!.set('w', -1);
    deleteObject(doc, b, 'test');
    expect(store.snapshot()).toEqual([]);

    getObjectsMap(doc).get(a)!.set('w', 20);
    expect(store.snapshot().map((object) => object.id)).toEqual([a]);
  });

  it('matches listObjects after random local and remote edits', () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const doc = new Y.Doc();
    const remote = new Y.Doc();
    const store = createObjectStore(doc);
    const sync = (from: Y.Doc, to: Y.Doc) =>
      Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));

    for (let round = 0; round < 200; round++) {
      const target = random(2) ? doc : remote;
      const ids = [...getObjectsMap(target).keys()];
      const id = ids[random(ids.length || 1)];
      // Few distinct z keys, so that ties are broken by id.
      const z = `a${random(5)}`;
      const action = id ? random(6) : 0;
      if (action === 0) add(target, z);
      else if (action === 1) updateObject(target, id!, { x: random(100), z }, 'test');
      else if (action === 2) updateObject(target, id!, { text: `t${random(9)}` }, 'test');
      else if (action === 3) deleteObject(target, id!, 'test');
      else if (action === 4)
        getObjectsMap(target)
          .get(id!)!
          .set('w', random(2) ? -1 : 10);
      else getObjectsMap(target).set(id!, getObjectsMap(target).get(id!)!.clone());
      if (random(3) === 0) {
        sync(remote, doc);
        sync(doc, remote);
      }
      expect(store.snapshot()).toEqual(listObjects(doc));
    }
  });
});
