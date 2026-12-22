// The textarea laid over an object's own text while it is edited, so it reads as typing on the
// object. Other people can type in the same
// object, so the textarea is kept equal to the shared Y.Text: otherwise the next keystroke
// would be diffed against stale content and delete what they wrote.
import { getObjectsMap } from '@mirro/shared';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import * as Y from 'yjs';

import { DEFAULT_SIZE, LOCAL_ORIGIN, updateFields } from './ops';
import { LINE_HEIGHT, TEXT_FONT, type TextLayout } from './text-layout';
import { diffText, isDeleted, mapIndex, type Delta } from './text-sync';

/** An input method (IME) composition in progress. */
interface Composition {
  /** The text when it began. */
  base: string;
  /** What other people changed since. */
  remote: Delta[];
}

export function TextEditor({
  doc,
  id,
  layout,
  wrapperRef,
  onWheel,
  onClose,
}: {
  doc: Y.Doc;
  id: string;
  layout: TextLayout;
  /** The canvas places this over the object, by setting its transform. */
  wrapperRef: RefObject<HTMLDivElement | null>;
  /** A wheel over the editor pans and zooms the board, as anywhere else on it. */
  onWheel: (event: WheelEvent) => void;
  onClose: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composition = useRef<Composition | null>(null);
  const [text] = useState(() => {
    const value = getObjectsMap(doc).get(id)?.get('text');
    return value instanceof Y.Text ? value : null;
  });
  // Fixed at mount: React must not rewrite the textarea on a later render.
  const [initial] = useState(() => text?.toString() ?? '');

  /** A centred textarea is as tall as its text; a top-aligned one fills the box. */
  function fitHeight(): void {
    const textarea = textareaRef.current;
    if (!textarea || layout.vertical !== 'middle') return;
    textarea.style.height = '0px';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }

  /** A text object grows with its text, so that no line is cut off. */
  function growth(textarea: HTMLTextAreaElement): { h?: number } {
    const object = getObjectsMap(doc).get(id);
    const height = object?.get('h');
    if (object?.get('type') !== 'text' || typeof height !== 'number') return {};
    // One over, as scrollHeight is rounded and a line a fraction too tall is not drawn.
    return textarea.scrollHeight > height ? { h: textarea.scrollHeight + 1 } : {};
  }

  /** Writes the finished composition, moved past whatever others changed meanwhile. */
  function commitComposition(textarea: HTMLTextAreaElement): void {
    const current = composition.current;
    composition.current = null;
    if (!current || !text) return;
    // The object may have been deleted while composing.
    if (getObjectsMap(doc).get(id)?.get('text') !== text) return;

    const edit = diffText(current.base, textarea.value, textarea.selectionEnd);
    let at = edit.start;
    // Tracked one by one, so that text others inserted inside a replaced range survives.
    let doomed = Array.from({ length: edit.removed }, (_, i) => edit.start + i);
    for (const delta of current.remote) {
      at = mapIndex(at, delta);
      doomed = doomed
        .filter((position) => !isDeleted(position, delta))
        .map((position) => mapIndex(position, delta, true));
    }

    const grown = growth(textarea);
    doc.transact(() => {
      for (const position of doomed.reverse()) text.delete(position, 1);
      if (edit.inserted) text.insert(at, edit.inserted);
      if (grown.h) updateFields(doc, id, grown);
    }, LOCAL_ORIGIN);

    textarea.value = text.toString();
    const caret = at + edit.inserted.length;
    textarea.setSelectionRange(caret, caret);
  }

  // A layout effect, so no change can slip in between the first render and the subscription.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || !text) return;

    const onChange = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      // Our own typing is already in the textarea. Undo and redo are not.
      if (transaction.origin === LOCAL_ORIGIN) return;
      const delta = event.delta;
      // Writing to the textarea would break the composition; catch up when it ends.
      if (composition.current) {
        composition.current.remote.push(delta);
        return;
      }
      const { selectionStart, selectionEnd, selectionDirection } = textarea;
      // A selection does not grow to take in text inserted at its edges.
      const start = mapIndex(selectionStart, delta, selectionStart !== selectionEnd);
      const end = selectionStart === selectionEnd ? start : mapIndex(selectionEnd, delta);
      textarea.value = text.toString();
      textarea.setSelectionRange(start, Math.max(start, end), selectionDirection);
      fitHeight();
    };

    if (textarea.value !== text.toString()) textarea.value = text.toString();
    text.observe(onChange);
    return () => {
      // Closed mid-composition: keep what was typed.
      commitComposition(textarea);
      text.unobserve(onChange);
    };
    // The editor is keyed by object id, so these never change while it is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  useLayoutEffect(fitHeight);

  // The caret goes to the end; the placeholder of a new text object is selected, to be replaced.
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const object = getObjectsMap(doc).get(id);
    const placeholder = object?.get('type') === 'text' && textarea.value === DEFAULT_SIZE.text.text;
    textarea.setSelectionRange(placeholder ? 0 : textarea.value.length, textarea.value.length);
  }, [doc, id]);

  // Native, because React's wheel listener is passive and cannot stop the page from zooming.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    wrapper.addEventListener('wheel', onWheel, { passive: false });
    return () => wrapper.removeEventListener('wheel', onWheel);
  }, [wrapperRef, onWheel]);

  return (
    <div
      ref={wrapperRef}
      data-object-id={id}
      onMouseDown={(event) => {
        if (event.target === textareaRef.current) return;
        event.preventDefault();
        textareaRef.current?.focus();
      }}
      // Invisible until the canvas has placed it.
      style={{ position: 'absolute', left: 0, top: 0, transformOrigin: '0 0', opacity: 0 }}
    >
      <div
        style={{
          position: 'absolute',
          left: layout.x,
          top: layout.y,
          width: layout.w,
          height: layout.h,
          padding: layout.padding,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: layout.vertical === 'middle' ? 'center' : 'flex-start',
        }}
      >
        <textarea
          ref={textareaRef}
          aria-label="Text"
          autoFocus
          rows={1}
          wrap={layout.singleLine ? 'off' : 'soft'}
          defaultValue={initial}
          onChange={(event) => {
            fitHeight();
            if (composition.current) return;
            const textarea = event.target;
            updateFields(doc, id, { text: textarea.value, ...growth(textarea) });
          }}
          onCompositionStart={(event) => {
            composition.current = { base: event.currentTarget.value, remote: [] };
          }}
          onCompositionEnd={(event) => commitComposition(event.currentTarget)}
          onKeyDown={(event) => {
            // Escape during a composition cancels the composition, not the editor.
            if (event.nativeEvent.isComposing) return;
            const done =
              event.key === 'Enter' && (layout.singleLine || event.metaKey || event.ctrlKey);
            if (event.key === 'Escape' || done) {
              event.preventDefault();
              onClose();
            }
          }}
          onBlur={onClose}
          style={{
            display: 'block',
            width: '100%',
            height: layout.vertical === 'middle' ? undefined : '100%',
            maxHeight: '100%',
            flexShrink: 0,
            margin: 0,
            padding: 0,
            border: 'none',
            outline: 'none',
            resize: 'none',
            overflow: 'hidden',
            background: 'transparent',
            fontFamily: TEXT_FONT,
            fontSize: layout.fontSize,
            fontWeight: layout.bold ? 'bold' : 'normal',
            lineHeight: LINE_HEIGHT,
            color: layout.color,
            caretColor: layout.color,
            textAlign: layout.align,
            whiteSpace: layout.singleLine ? 'pre' : 'pre-wrap',
            overflowWrap: 'break-word',
          }}
        />
      </div>
    </div>
  );
}
