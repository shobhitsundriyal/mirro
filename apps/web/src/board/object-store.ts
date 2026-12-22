// The board's objects as a sorted snapshot, kept up to date from Yjs events. Only what changed
// is read and validated again, so an unchanged object keeps its identity and its canvas node
// does not re-render.
import { getObjectsMap, readObject, type BoardObject } from '@mirro/shared';
import * as Y from 'yjs';

// The order of listObjects in @mirro/shared: z by char code, then id.
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface ObjectStore {
  /** Back to front, as listObjects returns them. The same array while nothing has changed. */
  snapshot(): BoardObject[];
  destroy(): void;
}

export function createObjectStore(doc: Y.Doc, onChange: () => void = () => {}): ObjectStore {
  const map = getObjectsMap(doc);
  const objects = new Map<string, BoardObject>();
  const dirty = new Set<string>(map.keys());
  let list: BoardObject[] = [];

  const observe = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    for (const event of events) {
      // The map itself: objects added, replaced or removed. Otherwise something inside one.
      if ((event.target as unknown) === map) {
        for (const key of (event as unknown as Y.YMapEvent<unknown>).keysChanged) {
          if (key !== null) dirty.add(key);
        }
      } else {
        dirty.add(String(event.path[0]));
      }
    }
    onChange();
  };
  map.observeDeep(observe);

  return {
    snapshot() {
      if (dirty.size === 0) return list;
      for (const id of dirty) {
        const value = map.get(id);
        const object = value instanceof Y.Map ? readObject(value) : null;
        if (object) objects.set(id, object);
        else objects.delete(id);
      }
      dirty.clear();
      list = [...objects.values()].sort((a, b) => compare(a.z, b.z) || compare(a.id, b.id));
      return list;
    },
    destroy: () => map.unobserveDeep(observe),
  };
}
