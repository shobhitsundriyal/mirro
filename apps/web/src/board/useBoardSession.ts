// One board, as this browser sees it: a Y.Doc synced over Hocuspocus, cached in IndexedDB for
// offline use, with awareness (presence) and a per-user undo stack.
import { HocuspocusProvider } from '@hocuspocus/provider';
import {
  getObjectsMap,
  listObjects,
  statelessMessageSchema,
  type BoardObject,
  type Role,
} from '@mirro/shared';
import { useEffect, useRef, useState } from 'react';
import { Awareness } from 'y-protocols/awareness';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';

import { env } from '../env';
import { LOCAL_ORIGIN } from './ops';

export type ConnectionStatus = 'connecting' | 'online' | 'offline' | 'denied';

export interface LocalUser {
  id: string;
  name: string;
  color: string;
}

export interface BoardSession {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  awareness: Awareness;
  undoManager: Y.UndoManager;
  user: LocalUser;
}

/** Presence colours. A user always gets the same one, so their cursor is recognisable. */
const PALETTE = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#06b6d4',
  '#3b82f6',
  '#a855f7',
  '#ec4899',
];

export function colorFor(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length] ?? PALETTE[0]!;
}

function deleteLocalCopy(name: string): Promise<void> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    // A blocked delete finishes once the other connection closes. Do not wait for it.
    request.onblocked = () => resolve();
  });
}

function parseStateless(payload: string) {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return null;
  }
  const parsed = statelessMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

export interface UseBoardSession {
  session: BoardSession | null;
  objects: BoardObject[];
  status: ConnectionStatus;
  role: Role;
}

/**
 * Opens the board. A role change from the server drops this browser's local copy and syncs
 * again, so edits made while read-only cannot sit in the doc, or be uploaded after a promotion.
 */
export function useBoardSession(
  boardId: string,
  token: string,
  user: { id: string; name: string },
  initialRole: Role,
): UseBoardSession {
  const [role, setRole] = useState<Role>(initialRole);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [objects, setObjects] = useState<BoardObject[]>([]);
  const [session, setSession] = useState<BoardSession | null>(null);
  const [generation, setGeneration] = useState(0);
  const resetLocal = useRef(false);

  useEffect(() => {
    let disposed = false;
    let dispose: () => Promise<void> = async () => {};
    const dbName = `mirro:${user.id}:${boardId}`;

    void (async () => {
      if (resetLocal.current) {
        resetLocal.current = false;
        await deleteLocalCopy(dbName);
      }
      if (disposed) return;

      setStatus('connecting');
      const doc = new Y.Doc();
      const objectsMap = getObjectsMap(doc);
      const awareness = new Awareness(doc);
      const localUser: LocalUser = { ...user, color: colorFor(user.id) };
      awareness.setLocalStateField('user', { name: localUser.name, color: localUser.color });
      awareness.setLocalStateField('cursor', null);
      awareness.setLocalStateField('selection', []);

      const persistence = new IndexeddbPersistence(dbName, doc);

      // Tracks the user's edits only. Remote updates arrive under the provider's own origin.
      const undoManager = new Y.UndoManager(objectsMap, {
        trackedOrigins: new Set([LOCAL_ORIGIN]),
        captureTimeout: 500,
      });

      let frame = 0;
      const refresh = () => {
        frame = 0;
        setObjects(listObjects(doc));
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(refresh);
      };
      objectsMap.observeDeep(schedule);
      void persistence.whenSynced.then(schedule);

      let denied = false;

      const provider = new HocuspocusProvider({
        url: env.VITE_SYNC_URL,
        name: boardId,
        token,
        document: doc,
        awareness,
        onStatus: ({ status: connection }) => {
          if (disposed) return;
          setStatus((current) => {
            if (current === 'denied') return current;
            if (connection === 'connected') return 'online';
            // Retries while offline must not hide the banner.
            if (connection === 'connecting' && current !== 'offline') return 'connecting';
            return 'offline';
          });
        },
        onDisconnect: () => {
          if (!disposed) setStatus((current) => (current === 'denied' ? current : 'offline'));
        },
        onAuthenticationFailed: () => {
          denied = true;
          if (!disposed) setStatus('denied');
        },
        onStateless: ({ payload }) => {
          const message = parseStateless(payload);
          if (!message || message.type !== 'role' || disposed) return;
          resetLocal.current = true;
          setRole(message.role);
          setGeneration((value) => value + 1);
        },
      });

      // The socket only notices a lost network after a long timeout, and retries with a long
      // backoff. The browser knows both sooner.
      const goOffline = () => {
        if (disposed || denied) return;
        provider.disconnect();
        // With no network the socket's close event can be very late, and until it arrives
        // connect() does nothing. Close it now, as the provider does for a dead connection.
        provider.configuration.websocketProvider.onClose({
          event: new CloseEvent('close', { code: 4408, reason: 'offline' }),
        });
        provider.onClose();
        setStatus((current) => (current === 'denied' ? current : 'offline'));
      };
      const goOnline = () => {
        if (disposed || denied) return;
        void provider.connect();
      };
      window.addEventListener('offline', goOffline);
      window.addEventListener('online', goOnline);

      setSession({ doc, provider, awareness, undoManager, user: localUser });
      schedule();

      dispose = async () => {
        window.removeEventListener('offline', goOffline);
        window.removeEventListener('online', goOnline);
        undoManager.destroy();
        objectsMap.unobserveDeep(schedule);
        if (frame) cancelAnimationFrame(frame);
        provider.destroy();
        awareness.destroy();
        await persistence.destroy();
        doc.destroy();
      };
    })();

    return () => {
      disposed = true;
      setSession(null);
      void dispose();
    };
    // `generation` is in the list so a role change reopens the board from scratch.
  }, [boardId, token, user, generation]);

  return { session, objects, status, role };
}
