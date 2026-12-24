// What editors see over the canvas about the AI: work in progress, what it just changed, and the
// requester's failures.
import type { AiJob } from '@mirro/shared';
import { useEffect, useState, type CSSProperties } from 'react';

import { ui } from '../ui';
import { describeEdit, progressText } from './ai-jobs';
import type { AiEditEntry } from './useAiEdits';
import type { AiJobs } from './useAiJobs';
import type { BoardSession } from './useBoardSession';

const ARRIVAL_MS = 15_000;

export function AiNotices({
  session,
  ai,
  edits,
  onShow,
  onUndo,
  onShowComments,
}: {
  session: BoardSession;
  ai: AiJobs;
  edits: AiEditEntry[];
  onShow: (edit: AiEditEntry) => void;
  onUndo: (jobId: string) => void;
  onShowComments: () => void;
}) {
  const [arrival, setArrival] = useState<{ jobId: string; session: BoardSession } | null>(null);

  useEffect(() => session.aiUndo.onArrive((jobId) => setArrival({ jobId, session })), [session]);

  useEffect(() => {
    if (!arrival) return;
    const timer = window.setTimeout(() => setArrival(null), ARRIVAL_MS);
    return () => window.clearTimeout(timer);
  }, [arrival]);

  const arrived =
    arrival?.session === session
      ? edits.find((edit) => edit.jobId === arrival.jobId && !edit.undone)
      : undefined;
  // Undone for good: taking the undo back must not raise the notice again.
  if (arrival && !arrived && edits.some((edit) => edit.jobId === arrival.jobId && edit.undone)) {
    setArrival(null);
  }

  return (
    <>
      {ai.active.map((job) => (
        <Progress key={job.id} job={job} userId={session.user.id} />
      ))}
      {arrived && (
        <div style={ui.notice}>
          <span role="status">AI {describeEdit(arrived)}</span>
          <button type="button" style={ui.secondaryButton} onClick={() => onShow(arrived)}>
            Show
          </button>
          <button type="button" style={ui.secondaryButton} onClick={() => onUndo(arrived.jobId)}>
            Undo
          </button>
          <button type="button" style={ui.secondaryButton} onClick={() => setArrival(null)}>
            Dismiss
          </button>
        </div>
      )}
      {ai.reviewed && (
        <div style={ui.notice}>
          <span role="status">Mirro AI left comments</span>
          <button
            type="button"
            style={ui.secondaryButton}
            onClick={() => {
              onShowComments();
              ai.dismissReviewed();
            }}
          >
            Show
          </button>
          <button type="button" style={ui.secondaryButton} onClick={ai.dismissReviewed}>
            Dismiss
          </button>
        </div>
      )}
      {ai.failed && (
        <div style={ui.notice}>
          <span role="alert" style={{ ...ui.error, minWidth: 0, overflowWrap: 'anywhere' }}>
            {ai.failed.error ?? 'The AI could not do this. Try again.'}
          </span>
          <button type="button" style={ui.secondaryButton} onClick={ai.dismissFailed}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

function Progress({ job, userId }: { job: AiJob; userId: string }) {
  const doing = progressText(job);
  const other = job.requestedBy && job.requestedBy.id !== userId ? job.requestedBy.name : null;
  return (
    <div style={{ ...ui.notice, flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
      <span role="status">
        {doing}
        {other && ` (asked by ${other})`}
      </span>
      <div
        role="progressbar"
        aria-label={doing}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={job.progress}
        style={trackStyle}
      >
        <div style={{ width: `${job.progress}%`, height: '100%', background: 'var(--accent)' }} />
      </div>
    </div>
  );
}

const trackStyle: CSSProperties = {
  height: 4,
  minWidth: 180,
  borderRadius: 999,
  overflow: 'hidden',
  background: 'var(--border-soft)',
};
