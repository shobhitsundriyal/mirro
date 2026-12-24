// One board, as this browser sees it: a Y.Doc synced over Hocuspocus, cached in IndexedDB for
// offline use, with awareness (presence) and a per-user undo stack.
import { HocuspocusProvider } from '@hocuspocus/provider';
import { getAiEditsMap, getObjectsMap, type BoardObject, type Role } from '@mirro/shared';
import { useEffect, useRef, useState } from 'react';
import { Awareness } from 'y-protocols/awareness';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';

import { env } from '../env';
import { emitLive } from '../live';
import { AiUndo } from './ai-undo';
import { deleteLocalCopy, localCopyName } from './local-copy';
import { createObjectStore } from './object-store';
import { LOCAL_ORIGIN } from './ops';
import { parseStateless } from './stateless';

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
  /** Ctrl+Z and redo go through this, so that the user's own AI edits are in the order. */
  aiUndo: AiUndo;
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

export interface UseBoardSession {
  session: BoardSession | null;
  objects: BoardObject[];
  status: ConnectionStatus;
  role: Role;
  /** The server's copy has arrived, so an empty `objects` means an empty board. */
  loaded: boolean;
}

/** A reset sooner than this after the last one is a repeat, and waits longer. */
const RESET_WINDOW_MS = 30_000;

/**
 * Opens the board. A role change from the server drops this browser's local copy and syncs
 * again, so edits made while read-only cannot sit in the doc, or be uploaded after a promotion.
 * A removed member's copy is dropped for good.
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
  const [loaded, setLoaded] = useState(false);
  const [session, setSession] = useState<BoardSession | null>(null);
  const [generation, setGeneration] = useState(0);
  const resetLocal = useRef(false);

  useEffect(() => {
    let disposed = false;
    let dispose: () => Promise<void> = async () => {};
    const dbName = localCopyName(user.id, boardId);

    void (async () => {
      if (resetLocal.current) {
        resetLocal.current = false;
        await deleteLocalCopy(dbName);
      }
      if (disposed) return;

      setStatus('connecting');
      setLoaded(false);
      const doc = new Y.Doc();
      const objectsMap = getObjectsMap(doc);
      const awareness = new Awareness(doc);
      const localUser: LocalUser = { ...user, color: colorFor(user.id) };
      awareness.setLocalStateField('user', { name: localUser.name, color: localUser.color });
      awareness.setLocalStateField('cursor', null);
      awareness.setLocalStateField('selection', []);

      const persistence = new IndexeddbPersistence(dbName, doc);

      // Tracks the user's edits only. Remote updates arrive under the provider's own origin.
      // The AI records are in scope so that undoing an AI edit by hand can itself be undone.
      const undoManager = new Y.UndoManager([objectsMap, getAiEditsMap(doc)], {
        trackedOrigins: new Set([LOCAL_ORIGIN]),
        captureTimeout: 500,
      });
      const aiUndo = new AiUndo(doc, undoManager, user.id);

      let frame = 0;
      let synced = false;
      const refresh = () => {
        frame = 0;
        setObjects(store.snapshot());
        // Set together, so that the board is never taken for empty before its objects are out.
        if (synced) setLoaded(true);
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(refresh);
      };
      const store = createObjectStore(doc, schedule);
      void persistence.whenSynced.then(schedule);

      let denied = false;
      let resetTimer = 0;
      let resetDelay = 0;
      let resetAt = -Infinity;

      const provider = new HocuspocusProvider({
        url: env.VITE_SYNC_URL,
        name: boardId,
        token,
        document: doc,
        awareness,
        onSynced: () => {
          aiUndo.start();
          synced = true;
          schedule();
        },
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
        // The server's reason for letting go of this board. The socket stays open, and the
        // provider would otherwise stay silently detached.
        onClose: ({ event }) => {
          if (disposed || denied) return;
          if (event.reason === 'Forbidden') revoke();
          else if (event.reason === 'Reset Connection') reconnect();
        },
        onStateless: ({ payload }) => {
          const message = parseStateless(payload);
          if (!message || disposed) return;
          if (message.type === 'comments') return emitLive({ type: 'comments', boardId });
          if (message.type === 'notification') return emitLive({ type: 'notification' });
          if (message.type === 'ai-job') {
            return emitLive({ type: 'ai-job', boardId, job: message.job });
          }
          resetLocal.current = true;
          setRole(message.role);
          setGeneration((value) => value + 1);
        },
      });

      /** Stops the socket, and any reconnecting, at once. */
      const dropSocket = (reason: string) => {
        window.clearTimeout(resetTimer);
        provider.disconnect();
        // The socket's close event can be very late, or never come with no network, and until it
        // arrives connect() does nothing. Close it now, as the provider does for a dead one.
        provider.configuration.websocketProvider.onClose({
          event: new CloseEvent('close', { code: 4408, reason }),
        });
        provider.onClose();
      };

      /** Removed from the board: nothing of it stays here, or gets uploaded if added again. */
      const revoke = () => {
        denied = true;
        setStatus('denied');
        dropSocket('forbidden');
        // Destroyed first, so that nothing is written after the delete.
        void persistence.destroy().then(() => deleteLocalCopy(dbName));
      };

      /** Connects again, so that the server decides: a deleted board then fails to authenticate. */
      const reconnect = () => {
        const now = Date.now();
        // At once the first time, then backing off, in case the reset keeps coming.
        resetDelay =
          now - resetAt < RESET_WINDOW_MS
            ? Math.min(Math.max(1000, resetDelay * 2), RESET_WINDOW_MS)
            : 0;
        resetAt = now + resetDelay;
        dropSocket('reset');
        resetTimer = window.setTimeout(() => void provider.connect(), resetDelay);
      };

      // The socket only notices a lost network after a long timeout, and retries with a long
      // backoff. The browser knows both sooner.
      const goOffline = () => {
        if (disposed || denied) return;
        dropSocket('offline');
        setStatus((current) => (current === 'denied' ? current : 'offline'));
      };
      const goOnline = () => {
        if (disposed || denied) return;
        void provider.connect();
      };
      window.addEventListener('offline', goOffline);
      window.addEventListener('online', goOnline);

      setSession({ doc, provider, awareness, undoManager, aiUndo, user: localUser });
      schedule();

      dispose = async () => {
        window.clearTimeout(resetTimer);
        window.removeEventListener('offline', goOffline);
        window.removeEventListener('online', goOnline);
        aiUndo.destroy();
        undoManager.destroy();
        store.destroy();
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

  return { session, objects, status, role, loaded };
}
