// The board header's "Export" button, its list of formats, and what an export has to say.
import type { BoardObject } from '@mirro/shared';
import { useEffect, useRef, useState } from 'react';

import { ui } from '../ui';
import { exportBoard, ExportError } from './export-board';
import type { ExportFormat } from './export-size';
import { HeaderMenu } from './HeaderMenu';

const FORMATS: { key: ExportFormat; label: string }[] = [
  { key: 'png', label: 'PNG image' },
  { key: 'svg', label: 'SVG image' },
  { key: 'pdf', label: 'PDF document' },
];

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
  return (
    <HeaderMenu
      label={exporting ? 'Exporting…' : 'Export'}
      groupLabel="Export as"
      busy={exporting}
      items={FORMATS}
      onPick={onExport}
    />
  );
}
