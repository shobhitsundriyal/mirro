// "Something changed, fetch it again" signals, from the socket to whoever shows that data.
export type LiveEvent = { type: 'comments'; boardId: string } | { type: 'notification' };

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
