import type { CSSProperties } from 'react';

import { setThemePreference, useTheme } from './theme';
import { ui } from './ui';

/** Flips between light and dark. The icon shows the theme it switches to. */
export function ThemeToggle({ style }: { style?: CSSProperties }) {
  const dark = useTheme() === 'dark';
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => setThemePreference(dark ? 'light' : 'dark')}
      style={{ ...ui.secondaryButton, display: 'inline-flex', padding: 7, ...style }}
    >
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {dark ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5" />
          </>
        ) : (
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        )}
      </svg>
    </button>
  );
}
