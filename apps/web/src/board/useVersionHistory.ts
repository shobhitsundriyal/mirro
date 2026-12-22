// Version history as the board sees it: which version is previewed, and restoring it.
import {
  canEdit,
  versionLabelSchema,
  type BoardObject,
  type Role,
  type Version,
} from '@mirro/shared';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { api, ApiError } from '../api';
import { restoreBoard } from './ops';
import { fullDate } from './time';
import type { BoardSession, ConnectionStatus } from './useBoardSession';

export interface Preview {
  version: Version;
  objects: BoardObject[];
}

type StackItem = BoardSession['undoManager']['undoStack'][number];

export interface Notice {
  id: number;
  session: BoardSession;
  /** The restore's undo step, or null if the board already matched. */
  item: StackItem | null;
}

export const versionName = (version: Version): string => version.label ?? 'Automatic save';

function backupLabel(version: Version): string {
  const label = `Before restoring ${version.label ?? fullDate(version.createdAt)}`
    .slice(0, 100)
    // The cut must not leave half of a surrogate pair.
    .replace(/[\uD800-\uDBFF]$/, '');
  const parsed = versionLabelSchema.safeParse(label);
  return parsed.success ? parsed.data : 'Before restoring';
}

const messageOf = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.message : fallback;

export function useVersionHistory({
  boardId,
  open,
  session,
  role,
  status,
}: {
  boardId: string;
  open: boolean;
  session: BoardSession | null;
  role: Role;
  status: ConnectionStatus;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Bumped when this hook saves a version, so that the list is fetched again. */
  const [revision, setRevision] = useState(0);
  // Each choice takes a new ticket; a response holding an old one is dropped.
  const ticket = useRef(0);
  // What is true now, for after an await.
  const latest = useRef({ session, role, status });
  useLayoutEffect(() => {
    latest.current = { session, role, status };
  });

  const back = useCallback(() => {
    ticket.current += 1;
    setPreview(null);
    setLoadingId(null);
    setError(null);
  }, []);

  // Closing the panel leaves the preview and cancels whatever is pending.
  useEffect(() => {
    if (open) return back;
  }, [open, back]);

  const choose = async (version: Version) => {
    const mine = ++ticket.current;
    setLoadingId(version.id);
    setError(null);
    try {
      const { objects } = await api.versionObjects(boardId, version.id);
      if (mine === ticket.current) setPreview({ version, objects });
    } catch (err) {
      if (mine === ticket.current) setError(messageOf(err, 'Could not load this version'));
    } finally {
      if (mine === ticket.current) setLoadingId(null);
    }
  };

  const restore = async () => {
    if (!preview || !session || status !== 'online' || restoring) return;
    const mine = ++ticket.current;
    setRestoring(true);
    setError(null);
    try {
      // The way back once the undo stack is gone, so nothing changes without it.
      await api.saveVersion(boardId, { label: backupLabel(preview.version) });
      setRevision((value) => value + 1);
      // The user left the preview while this was saving.
      if (mine !== ticket.current) return;
      const now = latest.current;
      if (now.session !== session || !canEdit(now.role)) {
        setError('Your access changed, so nothing was restored.');
        return;
      }
      if (now.status !== 'online') {
        setError('You went offline, so nothing was restored.');
        return;
      }
      session.undoManager.stopCapturing();
      const changed = restoreBoard(session.doc, preview.objects);
      session.undoManager.stopCapturing();
      back();
      setNotice({
        id: mine,
        session,
        item: changed ? (session.undoManager.undoStack.at(-1) ?? null) : null,
      });
    } catch (err) {
      if (mine === ticket.current) {
        setError(messageOf(err, 'Could not restore this version'));
      }
    } finally {
      setRestoring(false);
    }
  };

  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    preview: open ? preview : null,
    loadingId,
    restoring,
    error,
    notice,
    revision,
    choose,
    back,
    restore,
    dismissNotice,
  };
}

export type VersionHistory = ReturnType<typeof useVersionHistory>;
