// A textarea that completes "@" to a member of the board.
import type { Member } from '@mirro/shared';
import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from 'react';

import { activeQuery, applyChoice, matchMembers, type Mentionable } from './mentions';

export const BODY_MAX = 2000;

export interface MentionValue {
  text: string;
  /** Everyone picked from the list; two members can share a name, so the ids are kept. */
  chosen: Mentionable[];
}

export const EMPTY_VALUE: MentionValue = { text: '', chosen: [] };

export function MentionInput({
  value,
  onChange,
  onSubmit,
  members,
  label,
  inputRef,
}: {
  value: MentionValue;
  onChange: (value: MentionValue) => void;
  onSubmit: () => void;
  members: Member[];
  label: string;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const listId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(inputRef, () => textarea.current!, []);
  const nextCaret = useRef<number | null>(null);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(0);
  // An "@" the list was closed for, with the text it then had. It stays closed until that changes.
  const [closed, setClosed] = useState<{ start: number; text: string } | null>(null);

  const active = activeQuery(value.text, caret);
  const dismissed =
    active && closed?.start === active.start && value.text.startsWith(closed.text, closed.start);
  const options =
    focused && active && !dismissed ? matchMembers(members, active.query).slice(0, 6) : [];
  const open = options.length > 0;
  const index = Math.min(highlight, options.length - 1);

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    textarea.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  }, [value.text]);

  const choose = (member: Member) => {
    if (!active) return;
    const next = applyChoice(value.text, active, caret, member.name);
    if (next.text.length > BODY_MAX) return;
    nextCaret.current = next.caret;
    setCaret(next.caret);
    // "@Ana " would otherwise still offer "Ana Lima".
    setClosed({ start: active.start, text: next.text.slice(active.start, next.caret) });
    onChange({
      text: next.text,
      chosen: [...value.chosen, { id: member.userId, name: member.name }],
    });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === 'Enter' && mod) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (!open || !active) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const by = event.key === 'ArrowDown' ? 1 : -1;
      setHighlight((index + by + options.length) % options.length);
    } else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !mod) {
      event.preventDefault();
      choose(options[index]!);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setClosed({ start: active.start, text: value.text.slice(active.start, caret) });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <textarea
        ref={textarea}
        className="input"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${index}` : undefined}
        placeholder={`${label} (@ to mention)`}
        rows={3}
        maxLength={BODY_MAX}
        value={value.text}
        onChange={(event) => {
          setCaret(event.target.selectionStart);
          setHighlight(0);
          onChange({ ...value, text: event.target.value });
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        style={{ width: '100%', resize: 'vertical', fontSize: 14 }}
      />
      {/* In the flow, not floating, so the panel's scrolling cannot clip it. */}
      <ul id={listId} role="listbox" aria-label="Members" hidden={!open} style={listStyle}>
        {options.map((member, i) => (
          <li
            key={member.userId}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === index}
            // Keeps the focus, and so the list, in the textarea.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(member)}
            style={{
              ...optionStyle,
              ...(i === index && {
                background: 'var(--pressed-bg)',
                color: 'var(--pressed-text)',
              }),
            }}
          >
            <span>{member.name}</span>
            <span style={{ color: 'var(--muted)', fontSize: 12 }}>{member.email}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const listStyle: CSSProperties = {
  margin: 0,
  padding: 4,
  listStyle: 'none',
  border: '1px solid var(--border)',
  borderRadius: 8,
  background: 'var(--surface)',
};

const optionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  padding: '4px 8px',
  borderRadius: 6,
  cursor: 'pointer',
  fontSize: 14,
  overflowWrap: 'anywhere',
};
