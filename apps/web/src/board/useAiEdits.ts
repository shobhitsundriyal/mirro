// The board's records of AI edits, read again whenever they change.
import { getAiEditsMap, listAiEdits } from '@mirro/shared';
import { useMemo, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';

export type AiEditEntry = ReturnType<typeof listAiEdits>[number];

const NONE: AiEditEntry[] = [];

export function useAiEdits(doc: Y.Doc | null): AiEditEntry[] {
  const store = useMemo(() => {
    const cache: { edits: AiEditEntry[] | null } = { edits: null };
    return {
      subscribe(changed: () => void) {
        if (!doc) return () => {};
        const map = getAiEditsMap(doc);
        const onChange = () => {
          cache.edits = null;
          changed();
        };
        // It may have changed since it was first read.
        cache.edits = null;
        map.observe(onChange);
        return () => map.unobserve(onChange);
      },
      read: () => (doc ? (cache.edits ??= listAiEdits(doc)) : NONE),
    };
  }, [doc]);
  return useSyncExternalStore(store.subscribe, store.read);
}
