// Light or dark, chosen by the viewer and kept on this device. Never part of a board.
import { useSyncExternalStore } from 'react';
import { z } from 'zod';

// index.html reads the same key before first paint.
const STORAGE_KEY = 'mirro.theme';
const preferenceSchema = z.enum(['light', 'dark', 'system']);

export type ThemePreference = z.infer<typeof preferenceSchema>;
export type Theme = 'light' | 'dark';

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();
let preference = readStored();

function parsePreference(raw: unknown): ThemePreference {
  const parsed = preferenceSchema.safeParse(raw);
  return parsed.success ? parsed.data : 'system';
}

function readStored(): ThemePreference {
  try {
    return parsePreference(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage can be blocked; the system theme is followed instead.
    return 'system';
  }
}

export function getThemePreference(): ThemePreference {
  return preference;
}

export function getTheme(): Theme {
  if (preference !== 'system') return preference;
  return systemDark.matches ? 'dark' : 'light';
}

function apply(): void {
  document.documentElement.dataset.theme = getTheme();
  for (const listener of listeners) listener();
}

export function setThemePreference(next: ThemePreference): void {
  preference = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Not saved, so the choice lasts for this page load only.
  }
  apply();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, getThemePreference, getThemePreference);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, getTheme, getTheme);
}

systemDark.addEventListener('change', apply);
// Another tab changed it. A null key means the whole storage was cleared.
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  preference = parsePreference(event.newValue);
  apply();
});
apply();
