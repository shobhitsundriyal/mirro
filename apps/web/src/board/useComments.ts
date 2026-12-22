// A board's comment threads: loading, keeping them current, and the changes made to them.
import type { Comment, CreateReplyBody, CreateThreadBody } from '@mirro/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api, ApiError } from '../api';
import { onLive } from '../live';
import { navigate, usePathname } from '../router';
import type { ConnectionStatus } from './useBoardSession';

export interface Thread {
  root: Comment;
  replies: Comment[];
}

/** Where a thread that is still being written will be pinned. */
export interface CommentDraft {
  x: number;
  y: number;
  objectId: string | null;
}

const oldestFirst = (a: Comment, b: Comment) =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id);

/** Threads and their replies, oldest first. A reply whose thread is gone is left out. */
export function toThreads(comments: Comment[]): Thread[] {
  const sorted = [...comments].sort(oldestFirst);
  const threads = new Map<string, Thread>();
  for (const comment of sorted) {
    if (comment.parentId === null) threads.set(comment.id, { root: comment, replies: [] });
  }
  for (const comment of sorted) {
    if (comment.parentId !== null) threads.get(comment.parentId)?.replies.push(comment);
  }
  return [...threads.values()];
}

export function useComments(boardId: string, status: ConnectionStatus) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Requests are numbered so that a slow, older response never replaces a newer one.
  const sent = useRef(0);
  const applied = useRef(0);

  const load = useCallback(() => {
    const mine = ++sent.current;
    return api
      .comments(boardId)
      .then((loaded) => {
        if (mine <= applied.current) return;
        applied.current = mine;
        setComments(loaded);
        setError(null);
      })
      .catch((err: unknown) => {
        if (mine !== sent.current) return;
        setError(err instanceof ApiError ? err.message : 'Could not load the comments');
      })
      .finally(() => {
        if (mine === sent.current) setLoading(false);
      });
  }, [boardId]);

  /** A fetch that someone is waiting on: until it lands, the list may be behind. */
  const refetch = useCallback(() => {
    setLoading(true);
    return load();
  }, [load]);

  useEffect(() => {
    void load();
    return onLive((event) => {
      if (event.type === 'comments' && event.boardId === boardId) void load();
    });
  }, [boardId, load]);

  // Signals sent while this client was away are lost, so look again on coming back.
  useEffect(() => {
    if (status === 'online') void load();
  }, [status, load]);

  // The changes refetch even when they fail: a refusal often means the list is out of date.
  const createThread = async (body: CreateThreadBody) => {
    try {
      const created = await api.createThread(boardId, body);
      await refetch();
      return created;
    } catch (err) {
      void refetch();
      throw err;
    }
  };

  const reply = async (body: CreateReplyBody) => {
    try {
      await api.reply(boardId, body);
    } finally {
      await refetch();
    }
  };

  const resolve = async (commentId: string, resolved: boolean) => {
    try {
      await api.resolveComment(boardId, commentId, resolved);
    } finally {
      await refetch();
    }
  };

  const remove = async (commentId: string) => {
    try {
      await api.deleteComment(boardId, commentId);
    } catch (err) {
      // Already gone is as good as deleted.
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    } finally {
      // Not awaited: the caller drops its selection while the list is still loading, so a
      // thread the user deleted is never reported as "was deleted".
      void refetch();
    }
  };

  const threads = useMemo(() => (comments ? toThreads(comments) : null), [comments]);
  return {
    threads,
    error,
    loading,
    openCount: threads?.filter((thread) => !thread.root.resolved).length ?? 0,
    retry: refetch,
    createThread,
    reply,
    resolve,
    remove,
  };
}

export type BoardComments = ReturnType<typeof useComments>;

/** Hands over the thread named by ?comment= and takes it out of the URL, so it works again. */
export function useCommentLink(onLink: (threadId: string) => void) {
  const { pathname, search } = usePathname();
  const linked = search.get('comment');
  const handler = useRef(onLink);
  useEffect(() => {
    handler.current = onLink;
  });
  useEffect(() => {
    if (linked === null) return;
    const rest = new URLSearchParams(window.location.search);
    rest.delete('comment');
    const query = rest.toString();
    navigate(query ? `${pathname}?${query}` : pathname, { replace: true });
    handler.current(linked.toLowerCase());
  }, [linked, pathname]);
}
