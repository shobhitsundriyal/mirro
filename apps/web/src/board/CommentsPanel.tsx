// The comments panel beside the canvas: the threads, and writing to them.
import {
  canComment,
  canManage,
  createReplyBodySchema,
  createThreadBodySchema,
  type Comment,
  type Member,
  type Role,
} from '@mirro/shared';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type Ref,
  type SetStateAction,
} from 'react';

import { api, ApiError } from '../api';
import { ui } from '../ui';
import { EMPTY_VALUE, MentionInput, type MentionValue } from './MentionInput';
import { mentionIds, mentionSegments } from './mentions';
import { authorName } from './pins';
import { fullDate, timeAgo } from './time';
import type { BoardComments, CommentDraft, Thread } from './useComments';

const messageOf = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.message : fallback;

export function CommentsPanel({
  boardId,
  userId,
  role,
  comments,
  selectedThreadId,
  onSelectThread,
  draft,
  onDraftChange,
}: {
  boardId: string;
  userId: string;
  role: Role;
  comments: BoardComments;
  selectedThreadId: string | null;
  onSelectThread: Dispatch<SetStateAction<string | null>>;
  draft: CommentDraft | null;
  onDraftChange: Dispatch<SetStateAction<CommentDraft | null>>;
}) {
  const titleId = useId();
  const writable = canComment(role);
  const [showResolved, setShowResolved] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [members, setMembers] = useState<Member[]>([]);
  const [membersFailed, setMembersFailed] = useState(false);
  const { threads, error, loading } = comments;

  // Keeps "5 min ago" true while the panel stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!writable) return;
    let active = true;
    api
      .members({ kind: 'board', id: boardId })
      .then((loaded) => active && setMembers(loaded))
      .catch(() => active && setMembersFailed(true));
    return () => {
      active = false;
    };
  }, [boardId, writable]);

  const resolvedCount = threads?.filter((thread) => thread.root.resolved).length ?? 0;
  const shown = [
    ...(threads?.filter((thread) => !thread.root.resolved) ?? []),
    ...(threads?.filter(
      (thread) => thread.root.resolved && (showResolved || thread.root.id === selectedThreadId),
    ) ?? []),
  ];
  // Only a list fetched since the choice can say that a thread is gone.
  const gone =
    selectedThreadId !== null &&
    !loading &&
    !error &&
    threads !== null &&
    !threads.some((thread) => thread.root.id === selectedThreadId);

  return (
    <aside
      aria-labelledby={titleId}
      style={panelStyle}
      // The board's shortcuts skip text fields but not buttons. Escape goes on to the board
      // unless something in here has already taken it.
      onKeyDown={(event) => event.key !== 'Escape' && event.stopPropagation()}
    >
      <h2 id={titleId} style={{ margin: 0, fontSize: 16 }}>
        Comments
      </h2>
      {writable &&
        (draft ? (
          <NewThread
            draft={draft}
            members={members}
            create={comments.createThread}
            onCreated={(id) => {
              onSelectThread(id);
              // A pin placed while this one was being sent is a new draft, and stays.
              onDraftChange((current) => (current === draft ? null : current));
            }}
            onCancel={() => onDraftChange(null)}
          />
        ) : (
          <p style={ui.muted}>Pick the Comment tool, then click the board to start a thread.</p>
        ))}
      {writable && membersFailed && (
        <p style={ui.muted}>Mentions are unavailable: the member list did not load.</p>
      )}
      {error && (
        <>
          <p role="alert" style={ui.error}>
            {error}
          </p>
          <button type="button" style={ui.linkButton} onClick={() => void comments.retry()}>
            Try again
          </button>
        </>
      )}
      {gone && (
        <p role="status" style={ui.muted}>
          This comment was deleted.
        </p>
      )}
      {resolvedCount > 0 && (
        <label style={{ display: 'flex', gap: 6, fontSize: 13, color: 'var(--text-soft)' }}>
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(event) => {
              setShowResolved(event.target.checked);
              // Hiding resolved threads hides the selected one too.
              const selected = threads?.find((t) => t.root.id === selectedThreadId);
              if (!event.target.checked && selected?.root.resolved) onSelectThread(null);
            }}
          />
          Show resolved ({resolvedCount})
        </label>
      )}
      {!threads ? (
        !error && <p style={ui.muted}>Loading…</p>
      ) : shown.length === 0 ? (
        <p style={ui.muted}>{resolvedCount > 0 ? 'No open comments.' : 'No comments yet.'}</p>
      ) : (
        <ul style={listStyle}>
          {shown.map((thread) => (
            <ThreadItem
              key={thread.root.id}
              thread={thread}
              selected={thread.root.id === selectedThreadId}
              onSelect={onSelectThread}
              comments={comments}
              members={members}
              userId={userId}
              role={role}
              now={now}
            />
          ))}
        </ul>
      )}
    </aside>
  );
}

function NewThread({
  draft,
  members,
  create,
  onCreated,
  onCancel,
}: {
  draft: CommentDraft;
  members: Member[];
  create: BoardComments['createThread'];
  onCreated: (id: string) => void;
  onCancel: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);

  // Again for each new spot; the text already typed moves with it.
  useEffect(() => {
    input.current?.focus();
  }, [draft]);

  return (
    <Composer
      label="New comment"
      submitLabel="Comment"
      members={members}
      inputRef={input}
      onCancel={onCancel}
      send={async (body, mentions) => {
        const parsed = createThreadBodySchema.safeParse({
          body,
          mentions,
          x: draft.x,
          y: draft.y,
          ...(draft.objectId !== null && { objectId: draft.objectId }),
        });
        if (!parsed.success) throw new ApiError(0, 'This comment cannot be sent');
        onCreated((await create(parsed.data)).id);
      }}
    />
  );
}

function Composer({
  label,
  submitLabel,
  members,
  send,
  onCancel,
  inputRef,
}: {
  label: string;
  submitLabel: string;
  members: Member[];
  send: (body: string, mentions: string[]) => Promise<void>;
  onCancel?: () => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const [value, setValue] = useState<MentionValue>(EMPTY_VALUE);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // State lags a render behind, too late to stop a second Cmd+Enter.
  const busy = useRef(false);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    const body = value.text.trim();
    if (!body || busy.current) return;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      await send(body, mentionIds(body, value.chosen));
      setValue(EMPTY_VALUE);
    } catch (err) {
      setError(messageOf(err, 'Could not send this comment'));
    } finally {
      busy.current = false;
      setSending(false);
    }
  }

  return (
    <form noValidate onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <MentionInput
        label={label}
        members={members}
        value={value}
        onChange={setValue}
        onSubmit={() => void submit()}
        inputRef={inputRef}
      />
      <div style={rowStyle}>
        <button type="submit" style={ui.secondaryButton} disabled={sending || !value.text.trim()}>
          {submitLabel}
        </button>
        {onCancel && (
          <button type="button" style={ui.secondaryButton} onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p role="alert" style={ui.error}>
          {error}
        </p>
      )}
    </form>
  );
}

function ThreadItem({
  thread,
  selected,
  onSelect,
  comments,
  members,
  userId,
  role,
  now,
}: {
  thread: Thread;
  selected: boolean;
  onSelect: Dispatch<SetStateAction<string | null>>;
  comments: BoardComments;
  members: Member[];
  userId: string;
  role: Role;
  now: number;
}) {
  const { root, replies } = thread;
  const item = useRef<HTMLLIElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  if (confirming && !selected) setConfirming(false);
  const writable = canComment(role);
  const mayDelete = (comment: Comment) =>
    writable && (canManage(role) || comment.author?.id === userId);

  // A thread chosen from a pin or a notification may be out of sight.
  useEffect(() => {
    if (selected) item.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const run = async (change: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await change();
    } catch (err) {
      setError(messageOf(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const remove = (comment: Comment) =>
    run(async () => {
      await comments.remove(comment.id);
      if (comment.parentId === null) onSelect((current) => (current === root.id ? null : current));
    }, 'Could not delete this comment');

  return (
    <li
      ref={item}
      style={{ ...itemStyle, ...(selected && { borderColor: 'var(--accent)' }) }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !confirming) return;
        event.stopPropagation();
        setConfirming(false);
      }}
    >
      <button
        type="button"
        aria-expanded={selected}
        onClick={() => onSelect(selected ? null : root.id)}
        style={summaryStyle}
      >
        <CommentText comment={root} now={now}>
          <span style={metaStyle}>
            {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
            {root.resolved && ' · Resolved'}
          </span>
        </CommentText>
      </button>

      {selected && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '0 10px 10px' }}>
          {replies.length > 0 && (
            <ul
              style={{ ...listStyle, paddingLeft: 10, borderLeft: '2px solid var(--border-soft)' }}
            >
              {replies.map((reply) => (
                <li key={reply.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <CommentText comment={reply} now={now} />
                  {mayDelete(reply) && (
                    <button
                      type="button"
                      aria-label={`Delete reply by ${authorName(reply)}`}
                      style={{ ...ui.linkButton, color: 'var(--danger)' }}
                      disabled={busy}
                      onClick={() => remove(reply)}
                    >
                      Delete
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {writable && (
            <>
              <Composer
                label="Reply"
                submitLabel="Reply"
                members={members}
                send={async (body, mentions) => {
                  const parsed = createReplyBodySchema.safeParse({
                    body,
                    mentions,
                    parentId: root.id,
                  });
                  if (!parsed.success) throw new ApiError(0, 'This reply cannot be sent');
                  await comments.reply(parsed.data);
                }}
              />
              {confirming ? (
                <div role="group" aria-label="Confirm deletion" style={rowStyle}>
                  <span style={{ fontSize: 13, flexBasis: '100%' }}>
                    Delete this comment and its replies?
                  </span>
                  <button
                    type="button"
                    style={{ ...ui.secondaryButton, color: 'var(--danger)' }}
                    disabled={busy}
                    onClick={() => remove(root)}
                  >
                    Delete thread
                  </button>
                  <button
                    type="button"
                    autoFocus
                    style={ui.secondaryButton}
                    onClick={() => setConfirming(false)}
                  >
                    Keep it
                  </button>
                </div>
              ) : (
                <div style={rowStyle}>
                  <button
                    type="button"
                    style={ui.secondaryButton}
                    disabled={busy}
                    onClick={() =>
                      run(
                        () => comments.resolve(root.id, !root.resolved),
                        'Could not update this thread',
                      )
                    }
                  >
                    {root.resolved ? 'Reopen' : 'Resolve'}
                  </button>
                  {mayDelete(root) && (
                    <button
                      type="button"
                      style={{ ...ui.secondaryButton, color: 'var(--danger)' }}
                      disabled={busy}
                      onClick={() => (replies.length > 0 ? setConfirming(true) : remove(root))}
                    >
                      Delete
                    </button>
                  )}
                </div>
              )}
            </>
          )}
          {error && (
            <p role="alert" style={ui.error}>
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/** Author, time and body. Spans only, because a thread's summary is inside a button. */
function CommentText({
  comment,
  now,
  children,
}: {
  comment: Comment;
  now: number;
  children?: ReactNode;
}) {
  const names = comment.mentions.map((user) => user.name);
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <span style={metaStyle}>
        <strong style={{ color: 'var(--text)' }}>{authorName(comment)}</strong>
        {' · '}
        <time dateTime={comment.createdAt} title={fullDate(comment.createdAt)}>
          {timeAgo(comment.createdAt, now)}
        </time>
      </span>
      <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {mentionSegments(comment.body, names).map((segment, i) =>
          segment.mention ? (
            <span key={i} style={{ color: 'var(--accent)', fontWeight: 600 }}>
              {segment.text}
            </span>
          ) : (
            segment.text
          ),
        )}
      </span>
      {children}
    </span>
  );
}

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
  border: '1px solid var(--border)',
  borderRadius: 8,
  fontSize: 14,
};

const summaryStyle: CSSProperties = {
  font: 'inherit',
  display: 'block',
  width: '100%',
  padding: 10,
  textAlign: 'left',
  border: 'none',
  borderRadius: 8,
  background: 'none',
  color: 'var(--text)',
  cursor: 'pointer',
};

const rowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8 };

const metaStyle: CSSProperties = { color: 'var(--muted)', fontSize: 12 };
