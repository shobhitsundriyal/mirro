// The board's AI jobs, for editors: fetched, kept current from the socket, and started.
import type { AiJob } from '@mirro/shared';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { api, ApiError } from '../api';
import { onLive } from '../live';
import { applyFetched, isActive, mergeJobs, settlePrompt, type Prompt } from './ai-jobs';
import type { ConnectionStatus } from './useBoardSession';

/** In case a message about a job was lost. */
const POLL_MS = 5000;
const NO_JOBS: AiJob[] = [];

export function useAiJobs(
  boardId: string,
  enabled: boolean,
  status: ConnectionStatus,
  userId: string,
) {
  const [jobs, setJobs] = useState<AiJob[]>(NO_JOBS);
  const [usedToday, setUsedToday] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  // The critique asked for here whose comments have not been pointed out yet.
  const [unseenId, setUnseenId] = useState<string | null>(null);
  // Here and not in the panel, so that what was typed survives closing it.
  const [prompt, setPrompt] = useState<Prompt>({ text: '', sent: null });
  const settled = settlePrompt(prompt, jobs);
  if (settled !== prompt) setPrompt(settled);
  // Requests are numbered so that a slow, older response never replaces a newer one.
  const sent = useRef(0);
  const applied = useRef(0);
  const known = useRef(jobs);
  useLayoutEffect(() => {
    known.current = jobs;
  });

  const load = useCallback(() => {
    const mine = ++sent.current;
    const knownWhenSent = new Set(known.current.map((job) => job.id));
    api
      .aiJobs(boardId)
      .then((loaded) => {
        if (mine <= applied.current) return;
        applied.current = mine;
        setJobs((current) => applyFetched(current, knownWhenSent, loaded.jobs));
        setUsedToday(loaded.usedToday);
      })
      // The next poll, or coming back online, tries again.
      .catch(() => {});
  }, [boardId]);

  useEffect(() => {
    if (!enabled) return;
    load();
    return onLive((event) => {
      if (event.type === 'ai-job' && event.boardId === boardId) {
        setJobs((current) => mergeJobs(current, [event.job]));
      }
    });
  }, [boardId, enabled, load]);

  useEffect(() => {
    if (enabled && status === 'online') load();
  }, [enabled, status, load]);

  const active = useMemo(() => (enabled ? jobs.filter(isActive) : NO_JOBS), [enabled, jobs]);
  const waiting = active.length > 0;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  /** Asks for a job. Returns it, or null if it was refused. */
  const start = async (request: () => Promise<AiJob>) => {
    setPending(true);
    setError(null);
    try {
      const job = await request();
      setJobs((current) => mergeJobs(current, [job]));
      load();
      return job;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start the AI');
      return null;
    } finally {
      setPending(false);
    }
  };

  const groupNotes = (objectIds: string[]) => start(() => api.groupNotes(boardId, objectIds));
  const summarise = (objectIds: string[]) => start(() => api.summarise(boardId, objectIds));

  const critique = async (objectIds: string[]) => {
    const job = await start(() => api.critique(boardId, objectIds));
    if (job) setUnseenId(job.id);
  };

  const makeDiagram = async (at: { x: number; y: number }) => {
    const { text } = prompt;
    const job = await start(() => api.makeDiagram(boardId, { text: text.trim(), at }));
    if (job) setPrompt((current) => ({ ...current, sent: { jobId: job.id, text } }));
  };

  // Only the newest of the user's jobs: an older failure is history once they have tried again.
  const latest = enabled ? jobs.find((job) => job.requestedBy?.id === userId) : undefined;
  const failed = latest?.status === 'failed' && latest.id !== dismissedId ? latest : null;

  const reviewed = latest?.status === 'succeeded' && latest.id === unseenId ? latest : null;

  return {
    active,
    busy: active.some((job) => job.requestedBy?.id === userId),
    failed,
    dismissFailed: () => setDismissedId(latest?.id ?? null),
    reviewed,
    dismissReviewed: () => setUnseenId(null),
    usedToday: enabled ? usedToday : null,
    pending,
    error,
    groupNotes,
    summarise,
    critique,
    description: prompt.text,
    setDescription: (text: string) => setPrompt((current) => ({ ...current, text })),
    makeDiagram,
  };
}

export type AiJobs = ReturnType<typeof useAiJobs>;
