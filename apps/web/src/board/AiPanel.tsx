// The AI panel beside the canvas: asking for a change, and the changes the AI made lately.
import {
  MAX_AI_JOBS_PER_DAY,
  MAX_AI_PROMPT_LENGTH,
  MAX_AI_SPEECH_LENGTH,
  type BoardObject,
} from '@mirro/shared';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';

import { ui } from '../ui';
import { describeEdit, itemsToUse, notesToUse } from './ai-jobs';
import { fullDate, timeAgo } from './time';
import type { AiEditEntry } from './useAiEdits';
import type { AiJobs } from './useAiJobs';
import { useDictation } from './useDictation';

export function AiPanel({
  objects,
  selection,
  online,
  ai,
  edits,
  onUndo,
  onMakeDiagram,
  onMakeNotes,
}: {
  objects: BoardObject[];
  selection: string[];
  online: boolean;
  ai: AiJobs;
  edits: AiEditEntry[];
  onUndo: (jobId: string) => void;
  onMakeDiagram: () => void;
  onMakeNotes: () => void;
}) {
  const titleId = useId();
  const recentId = useId();
  const notesId = useId();
  const groupingId = useId();
  const itemsId = useId();
  const descriptionId = useId();
  const [now, setNow] = useState(Date.now);
  const summary = notesToUse(objects, selection, 1);
  const grouping = notesToUse(objects, selection, 2);
  const review = itemsToUse(objects, selection);
  // Said only when it is not what the line above already says.
  const groupingReason =
    summary.usable && !grouping.usable
      ? `To group, ${grouping.line.charAt(0).toLowerCase()}${grouping.line.slice(1)}`
      : null;
  const unavailable = !online || ai.busy || ai.pending;
  const waitReason = !online
    ? 'You are offline.'
    : ai.busy
      ? 'Wait for your current request to finish.'
      : null;
  const describable = !unavailable && ai.description.trim() !== '';

  const speechId = useId();
  const speechBox = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation();
  const dictating = dictation.state !== 'idle';
  const notable = !unavailable && !dictating && ai.speech.trim() !== '';
  // The newest words stay in view: the box cannot be scrolled by typing while it listens.
  useLayoutEffect(() => {
    const box = speechBox.current;
    if (dictating && box) box.scrollTop = box.scrollHeight;
  }, [dictating, ai.speech]);

  // Keeps "5 min ago" true while the panel stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <aside aria-labelledby={titleId} style={panelStyle}>
      <h2 id={titleId} style={{ margin: 0, fontSize: 16 }}>
        AI
      </h2>
      {waitReason && <p style={ui.muted}>{waitReason}</p>}
      <div style={actionStyle}>
        <span id={notesId} style={lineStyle}>
          {summary.line}
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <ActionButton
            disabled={!grouping.usable || unavailable}
            describedBy={groupingReason ? `${notesId} ${groupingId}` : notesId}
            onClick={() => void ai.groupNotes(grouping.ids)}
          >
            Group notes
          </ActionButton>
          <ActionButton
            disabled={!summary.usable || unavailable}
            describedBy={notesId}
            onClick={() => void ai.summarise(summary.ids)}
          >
            Summarise
          </ActionButton>
        </div>
        {groupingReason && (
          <span id={groupingId} style={lineStyle}>
            {groupingReason}
          </span>
        )}
      </div>
      <div style={actionStyle}>
        <span id={itemsId} style={lineStyle}>
          {review.line}
        </span>
        <ActionButton
          disabled={!review.usable || unavailable}
          describedBy={itemsId}
          onClick={() => void ai.critique(review.ids)}
        >
          Critique
        </ActionButton>
      </div>
      <div style={actionStyle}>
        <label htmlFor={speechId} style={lineStyle}>
          Say your ideas
        </label>
        <textarea
          ref={speechBox}
          id={speechId}
          className="input"
          rows={4}
          maxLength={MAX_AI_SPEECH_LENGTH}
          placeholder="We should add dark mode. Sign-in is too slow. Ask Asha about pricing."
          readOnly={dictating}
          value={ai.speech}
          onChange={(event) => ai.setSpeech(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            if (notable) onMakeNotes();
          }}
          style={{ width: '100%', resize: 'vertical', fontSize: 14 }}
        />
        <div style={{ display: 'flex', gap: 8 }}>
          {dictation.supported && (
            // One button for both, so that focus stays on it. Not while a request runs: its success
            // empties the box, and dictation would bring the old text back.
            <ActionButton
              disabled={!dictating && unavailable}
              onClick={() =>
                dictating ? dictation.stop() : dictation.start(ai.speech, ai.setSpeech)
              }
            >
              {dictating ? 'Stop dictation' : 'Start dictation'}
            </ActionButton>
          )}
          <ActionButton disabled={!notable} onClick={onMakeNotes}>
            Make notes
          </ActionButton>
        </div>
        <span role="status" style={lineStyle}>
          {dictating && 'Listening…'}
        </span>
        {dictation.message && (
          <span role="alert" style={{ ...ui.error, fontSize: 13 }}>
            {dictation.message}
          </span>
        )}
        <span style={{ color: 'var(--muted)', fontSize: 12 }}>
          {dictation.supported
            ? 'Your browser turns speech into text, and may send the audio to its maker to do that.'
            : 'This browser cannot turn speech into text. Type or paste your ideas instead.'}
        </span>
      </div>
      <div style={actionStyle}>
        <label htmlFor={descriptionId} style={lineStyle}>
          Describe a diagram
        </label>
        <textarea
          id={descriptionId}
          className="input"
          rows={4}
          maxLength={MAX_AI_PROMPT_LENGTH}
          placeholder="A customer places an order. If it is in stock, ship it, otherwise refund them."
          value={ai.description}
          onChange={(event) => ai.setDescription(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            if (describable) onMakeDiagram();
          }}
          style={{ width: '100%', resize: 'vertical', fontSize: 14 }}
        />
        <ActionButton disabled={!describable} onClick={onMakeDiagram}>
          Make diagram
        </ActionButton>
      </div>
      <p style={{ ...ui.muted, fontSize: 12 }}>
        Text on the items used, and what you type or dictate here, are sent to Groq, an outside AI
        service.
        {ai.usedToday !== null && (
          <>
            <br />
            {ai.usedToday} of {MAX_AI_JOBS_PER_DAY} requests used today
          </>
        )}
      </p>
      {ai.error && (
        <p role="alert" style={{ ...ui.error, overflowWrap: 'anywhere' }}>
          {ai.error}
        </p>
      )}
      <h3 id={recentId} style={{ margin: 0, fontSize: 14 }}>
        Recent AI edits
      </h3>
      {edits.length === 0 ? (
        <p style={ui.muted}>None yet.</p>
      ) : (
        <ul aria-labelledby={recentId} style={listStyle}>
          {edits.map((edit) => {
            const done = describeEdit(edit);
            const iso = new Date(edit.createdAt).toISOString();
            return (
              <li key={edit.jobId} style={itemStyle}>
                <span>{done.charAt(0).toUpperCase() + done.slice(1)}</span>
                <span style={{ color: 'var(--muted)', fontSize: 12 }}>
                  {edit.requestedBy && `${edit.requestedBy.name} · `}
                  <time dateTime={iso} title={fullDate(iso)}>
                    {timeAgo(iso, now)}
                  </time>
                </span>
                {edit.undone ? (
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>Undone</span>
                ) : (
                  <button
                    type="button"
                    style={{ ...ui.secondaryButton, alignSelf: 'flex-start' }}
                    onClick={() => onUndo(edit.jobId)}
                  >
                    Undo
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

/** The actions look alike: none of them is the one thing to do here. */
function ActionButton({
  disabled,
  describedBy,
  onClick,
  children,
}: {
  disabled: boolean;
  describedBy?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onClick}
      style={{
        ...ui.secondaryButton,
        flex: '1 0 auto',
        ...(disabled && { opacity: 0.5, cursor: 'default' }),
      }}
    >
      {children}
    </button>
  );
}

const actionStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 };

const lineStyle: CSSProperties = { fontSize: 13, color: 'var(--text-soft)' };

const panelStyle: CSSProperties = {
  flex: '0 0 300px',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 14,
  boxSizing: 'border-box',
  overflowY: 'auto',
  background: 'var(--surface)',
  borderLeft: '1px solid var(--border-soft)',
};

const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  margin: 0,
  padding: 0,
  listStyle: 'none',
};

const itemStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: 10,
  border: '1px solid var(--border)',
  borderRadius: 8,
  fontSize: 14,
};
