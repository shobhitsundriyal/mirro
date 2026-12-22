// The comment pins, as HTML buttons over the canvas. The canvas positions them by writing their
// transforms, so that panning does not render React.
import { memo, useEffect, type CSSProperties, type RefObject } from 'react';

import { DRAFT_PIN, PIN_SIZE, type Pin } from './pins';

export const CommentPins = memo(function CommentPins({
  pins,
  overlayRef,
  onWheel,
  onPinClick,
  onPinFocus,
}: {
  pins: Pin[];
  /** Its children are the pins, in the order of `pins`. */
  overlayRef: RefObject<HTMLDivElement | null>;
  /** A wheel over a pin pans and zooms the board, as anywhere else on it. */
  onWheel: (event: WheelEvent) => void;
  onPinClick: (id: string) => void;
  onPinFocus: (id: string) => void;
}) {
  // Native, because React's wheel listener is passive and cannot stop the page from zooming.
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    overlay.addEventListener('wheel', onWheel, { passive: false });
    return () => overlay.removeEventListener('wheel', onWheel);
  }, [overlayRef, onWheel]);

  return (
    <div ref={overlayRef} style={overlayStyle}>
      {pins.map((pin) => (
        <button
          key={pin.id}
          type="button"
          aria-label={pin.label}
          aria-pressed={pin.id === DRAFT_PIN ? undefined : pin.selected}
          title={pin.label}
          onClick={() => pin.id !== DRAFT_PIN && onPinClick(pin.id)}
          onFocus={() => onPinFocus(pin.id)}
          style={{
            ...pinStyle,
            ...(pin.selected && selectedStyle),
            ...(pin.id === DRAFT_PIN && { borderStyle: 'dashed' }),
          }}
        >
          {pin.initial}
        </button>
      ))}
    </div>
  );
});

const overlayStyle: CSSProperties = {
  position: 'absolute',
  inset: 0,
  // Not "hidden": that can still be scrolled, which focusing an off-screen pin would do.
  overflow: 'clip',
  pointerEvents: 'none',
  // Keeps the selected pin's z-index below the toolbar and panels.
  zIndex: 0,
  cursor: 'default',
};

const pinStyle: CSSProperties = {
  position: 'absolute',
  left: -PIN_SIZE / 2,
  top: -PIN_SIZE / 2,
  width: PIN_SIZE,
  height: PIN_SIZE,
  padding: 0,
  font: 'inherit',
  fontSize: 13,
  fontWeight: 600,
  borderRadius: '50% 50% 50% 4px',
  // Longhands, as the selected and draft pins override them one at a time.
  borderWidth: 2,
  borderStyle: 'solid',
  borderColor: 'var(--accent)',
  background: 'var(--surface)',
  color: 'var(--text)',
  boxShadow: 'var(--shadow-float)',
  cursor: 'pointer',
  pointerEvents: 'auto',
};

const selectedStyle: CSSProperties = {
  background: 'var(--primary-bg)',
  borderColor: 'var(--on-color)',
  color: 'var(--on-color)',
  zIndex: 1,
};
