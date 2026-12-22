// Who else is on the board, from Yjs awareness: name, colour, cursor and selection.
import { useEffect, useState } from 'react';
import type { Awareness } from 'y-protocols/awareness';

import type { Point } from './geometry';

export interface Peer {
  clientId: number;
  name: string;
  color: string;
  cursor: Point | null;
  selection: string[];
  isSelf: boolean;
}

interface AwarenessUser {
  name?: unknown;
  color?: unknown;
}

function readPoint(value: unknown): Point | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y } = value as { x?: unknown; y?: unknown };
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : null;
}

/**
 * Reads the awareness states into peers. Remote states are untrusted, so every field is
 * checked by hand: a bad state is skipped, never rendered.
 */
export function readPeers(awareness: Awareness): Peer[] {
  const peers: Peer[] = [];
  for (const [clientId, state] of awareness.getStates()) {
    const user = (state.user ?? {}) as AwarenessUser;
    const name = typeof user.name === 'string' && user.name ? user.name.slice(0, 80) : 'Guest';
    const color =
      typeof user.color === 'string' && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : '#64748b';
    const selection = Array.isArray(state.selection)
      ? state.selection.filter((id): id is string => typeof id === 'string').slice(0, 500)
      : [];
    peers.push({
      clientId,
      name,
      color,
      cursor: readPoint(state.cursor),
      selection,
      isSelf: clientId === awareness.clientID,
    });
  }
  return peers;
}

export function usePeers(awareness: Awareness | null): Peer[] {
  const [peers, setPeers] = useState<Peer[]>([]);

  useEffect(() => {
    if (!awareness) return;
    const update = () => setPeers(readPeers(awareness));
    update();
    awareness.on('change', update);
    return () => awareness.off('change', update);
  }, [awareness]);

  return peers;
}
