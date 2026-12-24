// "Something changed, fetch it again" signals, from the socket to whoever shows that data.
import type { AiJob } from '@mirro/shared';

export type LiveEvent =
  | { type: 'comments'; boardId: string }
  | { type: 'notification' }
  // The one that carries its news, so that progress needs no fetch.
  | { type: 'ai-job'; boardId: string; job: AiJob };

type Listener = (event: LiveEvent) => void;

const listeners = new Set<Listener>();

export function emitLive(event: LiveEvent): void {
  for (const listener of listeners) listener(event);
}

export function onLive(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
