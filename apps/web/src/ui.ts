// Shared inline styles for the screens around the canvas. The canvas itself is Konva.
import type { CSSProperties } from 'react';

const font = '"Figtree Variable", system-ui, -apple-system, "Segoe UI", sans-serif';

export const ui = {
  page: {
    minHeight: '100%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontFamily: font,
    color: 'var(--text)',
    padding: 24,
    boxSizing: 'border-box',
  } satisfies CSSProperties,
  card: {
    width: '100%',
    maxWidth: 380,
    background: 'var(--surface)',
    borderRadius: 12,
    boxShadow: 'var(--shadow-card)',
    padding: 28,
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    boxSizing: 'border-box',
  } satisfies CSSProperties,
  heading: { margin: 0, fontSize: 24 } satisfies CSSProperties,
  muted: { margin: 0, color: 'var(--muted)', fontSize: 14 } satisfies CSSProperties,
  label: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    fontSize: 13,
    color: 'var(--text-soft)',
  } satisfies CSSProperties,
  primaryButton: {
    font: 'inherit',
    fontSize: 15,
    padding: '9px 12px',
    border: 'none',
    borderRadius: 8,
    background: 'var(--primary-bg)',
    color: 'var(--on-color)',
    cursor: 'pointer',
  } satisfies CSSProperties,
  secondaryButton: {
    font: 'inherit',
    fontSize: 14,
    padding: '6px 10px',
    border: '1px solid var(--border)',
    borderRadius: 8,
    background: 'var(--surface)',
    color: 'var(--text-soft)',
    cursor: 'pointer',
  } satisfies CSSProperties,
  linkButton: {
    font: 'inherit',
    fontSize: 13,
    border: 'none',
    background: 'none',
    color: 'var(--accent)',
    cursor: 'pointer',
    padding: 0,
    alignSelf: 'flex-start',
  } satisfies CSSProperties,
  error: { margin: 0, color: 'var(--danger)', fontSize: 14 } satisfies CSSProperties,
} as const;
