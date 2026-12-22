// The zoom buttons, bottom left of the canvas.
import type { CSSProperties, Ref } from 'react';

import { ui } from '../ui';

export function ZoomControls({
  narrow,
  labelRef,
  onZoomOut,
  onZoomIn,
  onReset,
  onFit,
}: {
  /** No room beside the toolbar, which is centred at the bottom, so they go to the top. */
  narrow: boolean;
  /** The canvas writes the percent here itself, so that zooming does not render React. */
  labelRef: Ref<HTMLButtonElement>;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onReset: () => void;
  onFit: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Zoom"
      // Keeps focus where it is, so zooming does not close the text editor.
      onMouseDown={(event) => event.preventDefault()}
      style={{ ...groupStyle, ...(narrow ? { top: 12 } : { bottom: 12 }) }}
    >
      <button
        type="button"
        aria-label="Zoom out"
        title="Zoom out"
        onClick={onZoomOut}
        style={button}
      >
        −
      </button>
      <button
        type="button"
        ref={labelRef}
        aria-label="Zoom 100%, reset to 100%"
        title="Zoom to 100%"
        onClick={onReset}
        style={{ ...button, minWidth: 58 }}
      >
        100%
      </button>
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={onZoomIn} style={button}>
        +
      </button>
      <button type="button" title="Fit all objects (Shift+1)" onClick={onFit} style={button}>
        Fit
      </button>
    </div>
  );
}

const groupStyle: CSSProperties = {
  position: 'absolute',
  left: 12,
  display: 'flex',
  gap: 4,
  padding: 4,
  background: 'var(--surface)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-card)',
  cursor: 'default',
};

const button: CSSProperties = { ...ui.secondaryButton, fontVariantNumeric: 'tabular-nums' };
