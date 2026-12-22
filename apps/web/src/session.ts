// The signed-in user. Kept in localStorage so a reload stays signed in.
import { authResponseSchema, type User } from '@mirro/shared';

const STORAGE_KEY = 'mirro.session';

export interface Session {
  token: string;
  user: User;
}

let current: Session | null = readStored();
const listeners = new Set<() => void>();

function readStored(): Session | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = authResponseSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // Storage can be blocked (private mode); the user just has to sign in again.
    return null;
  }
}

export function getSession(): Session | null {
  return current;
}

export function getToken(): string | null {
  return current?.token ?? null;
}

export function saveSession(session: Session): void {
  current = session;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Still signed in for this page load.
  }
  notify();
}

export function clearSession(): void {
  current = null;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored, nothing to remove.
  }
  notify();
}

export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}
