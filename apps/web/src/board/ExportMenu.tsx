// The board header's "Export" button, its list of formats, and what an export has to say.
import type { BoardObject } from '@mirro/shared';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';

import { ui } from '../ui';
import { exportBoard, ExportError } from './export-board';
import type { ExportFormat } from './export-size';

const FORMATS: { format: ExportFormat; label: string }[] = [
  { format: 'png', label: 'PNG image' },
  { format: 'svg', label: 'SVG image' },
  { format: 'pdf', label: 'PDF document' },
];

const MENU_WIDTH = 180;

export interface ExportMessage {
  role: 'alert' | 'status';
  text: string;
}

/** Runs one export at a time and keeps what came of it. */
export function useBoardExport(title: string) {
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState<ExportMessage | null>(null);
  // A ref, so that two presses before a render cannot both start.
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const start = async (objects: readonly BoardObject[], format: ExportFormat) => {
    if (running.current) return;
    running.current = true;
    setExporting(true);
    setMessage(null);
    let result: ExportMessage | null = null;
    try {
      const { scale } = await exportBoard({ objects, title, format });
      if (scale !== null && scale < 1) {
        const percent = Math.min(99, Math.round(scale * 100));
        result = {
          role: 'status',
          text: `This board is large, so the ${format.toUpperCase()} was saved at ${percent}% size. SVG keeps every detail.`,
        };
      }
    } catch (error) {
      if (!(error instanceof ExportError)) console.error(error);
      result = {
        role: 'alert',
        text:
          error instanceof ExportError
            ? error.message
            : 'Could not export the board. Please try again.',
      };
    }
    running.current = false;
    if (!mounted.current) return;
    setExporting(false);
    setMessage(result);
  };

  return { exporting, message, start, dismiss: () => setMessage(null) };
}

export function ExportNotice({
  message,
  onDismiss,
}: {
  message: ExportMessage;
  onDismiss: () => void;
}) {
  return (
    <div style={ui.notice}>
      <span role={message.role}>{message.text}</span>
      <button type="button" style={ui.secondaryButton} onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

export function ExportMenu({
  exporting,
  onExport,
}: {
  exporting: boolean;
  onExport: (format: ExportFormat) => void;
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
    const onKey = (event: KeyboardEvent) => {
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
    setSide(right >= MENU_WIDTH ? 'right' : 'left');
    setOpen(!open);
  };

  return (
    <div
      ref={root}
      style={{ position: 'relative' }}
      // The board's shortcuts would otherwise act on keys pressed on these buttons.
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={exporting}
        style={{ ...ui.secondaryButton, ...(exporting && { cursor: 'progress' }) }}
        onClick={toggle}
      >
        {exporting ? 'Exporting…' : 'Export'}
      </button>

      {open && (
        <div id={listId} role="group" aria-label="Export as" style={{ ...menuStyle, [side]: 0 }}>
          {FORMATS.map(({ format, label }) => (
            <button
              key={format}
              type="button"
              style={ui.secondaryButton}
              onClick={() => {
                setOpen(false);
                button.current?.focus();
                onExport(format);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const menuStyle: CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 6px)',
  zIndex: 10,
  width: MENU_WIDTH,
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
