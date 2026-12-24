// A button in the board header with a list of things to pick under it.
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';

import { ui } from '../ui';

/**
 * The board's shortcuts would otherwise act on keys pressed on these buttons. Ctrl and Cmd
 * ones pass, so that Ctrl+Z works while a button still has focus.
 */
export function holdKeys(event: KeyboardEvent): void {
  if (!event.metaKey && !event.ctrlKey) event.stopPropagation();
}

export function HeaderMenu<K extends string>({
  label,
  groupLabel,
  busy = false,
  width = 180,
  items,
  onPick,
}: {
  label: string;
  groupLabel: string;
  busy?: boolean;
  width?: number;
  items: readonly { key: K; label: string; hint?: string }[];
  onPick: (key: K) => void;
}) {
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // Which edge of the button the list lines up with, so that it stays on a narrow screen.
  const [side, setSide] = useState<'left' | 'right'>('right');

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    // Captured, so that closing the list is all Escape does.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const toggle = () => {
    const right = button.current?.getBoundingClientRect().right ?? 0;
    setSide(right >= width ? 'right' : 'left');
    setOpen(!open);
  };

  return (
    <div ref={root} style={{ position: 'relative' }} onKeyDown={holdKeys}>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={busy}
        style={{ ...ui.secondaryButton, ...(busy && { cursor: 'progress' }) }}
        onClick={toggle}
      >
        {label}
      </button>

      {open && (
        <div
          id={listId}
          role="group"
          aria-label={groupLabel}
          style={{ ...menuStyle, width, [side]: 0 }}
        >
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              style={{ ...ui.secondaryButton, ...(item.hint && { textAlign: 'left' }) }}
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                onPick(item.key);
              }}
            >
              {item.label}
              {item.hint && <span style={hintStyle}>{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export const hintStyle: CSSProperties = { display: 'block', color: 'var(--muted)', fontSize: 12 };

const menuStyle: CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 6px)',
  zIndex: 10,
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: 8,
  background: 'var(--surface)',
  border: '1px solid var(--border-soft)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-float)',
};
