// The rules of the AI features that need no React: merging news about jobs, choosing which notes
// a request uses, and wording what an edit did.
import {
  aiJobSchema,
  aiJobsResponseSchema,
  MAX_AI_NOTES,
  type AiEdit,
  type AiJob,
  type AiJobKind,
  type BoardObject,
} from '@mirro/shared';
import { z } from 'zod';

export const isActive = (job: AiJob): boolean =>
  job.status === 'queued' || job.status === 'running';

/** The job list, without any job this build cannot read, such as one of a newer kind. */
export const jobListSchema = aiJobsResponseSchema.extend({
  jobs: z.array(z.unknown()).transform((items) =>
    items.flatMap((item) => {
      const parsed = aiJobSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  ),
});

const DOING: Record<AiJobKind, string> = {
  cluster: 'Grouping notes…',
  diagram: 'Drawing the diagram…',
  summary: 'Summarising notes…',
};

export const progressText = ({ kind, status }: Pick<AiJob, 'kind' | 'status'>): string =>
  status === 'queued' ? 'Waiting for the AI…' : DOING[kind];

/** The description of a diagram as typed, and the job it was last sent with. */
export interface Prompt {
  text: string;
  sent: { jobId: string; text: string } | null;
}

/**
 * Empties the description once its diagram is drawn, unless it has been changed since. A failure
 * keeps it, to be tried again. Returns the same value while there is nothing to do.
 */
export function settlePrompt(prompt: Prompt, jobs: readonly AiJob[]): Prompt {
  const { sent, text } = prompt;
  const job = sent && jobs.find((candidate) => candidate.id === sent.jobId);
  if (!job || isActive(job)) return prompt;
  return { text: job.status === 'succeeded' && text === sent.text ? '' : text, sent: null };
}

/** Adds news about jobs, newest job first. A finished job is final, so late news about it is ignored. */
export function mergeJobs(current: readonly AiJob[], incoming: readonly AiJob[]): AiJob[] {
  const byId = new Map(current.map((job) => [job.id, job]));
  for (const job of incoming) {
    const prev = byId.get(job.id);
    // A running job can go back to waiting, when the provider's limit is reached.
    if (!prev || isActive(prev)) byId.set(job.id, job);
  }
  return [...byId.values()].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id),
  );
}

/**
 * Takes in a fetched list. A live job that was known when the request was sent and is not in the
 * answer has aged out on the server, so it is dropped, or it would be waited on for ever.
 */
export function applyFetched(
  current: readonly AiJob[],
  knownWhenSent: ReadonlySet<string>,
  fetched: readonly AiJob[],
): AiJob[] {
  const listed = new Set(fetched.map((job) => job.id));
  const kept = current.filter(
    (job) => !isActive(job) || listed.has(job.id) || !knownWhenSent.has(job.id),
  );
  return mergeJobs(kept, fetched);
}

export interface NotesToUse {
  ids: string[];
  /** Said under the button: what will be used, or why nothing can be. */
  line: string;
  usable: boolean;
}

/**
 * The selected notes, or every note on the board when none is selected. Blank notes never count.
 * `minimum` is the fewest the request makes sense with.
 */
export function notesToUse(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  minimum: number,
): NotesToUse {
  const notes = objects.filter((object) => object.type === 'sticky' && object.text.trim() !== '');
  const wanted = new Set(selectedIds);
  const selected = notes.filter((note) => wanted.has(note.id));
  const used = selected.length > 0 ? selected : notes;
  const ids = used.map((note) => note.id);
  const refuse = (line: string): NotesToUse => ({ ids, line, usable: false });

  if (selected.length > 0 && selected.length < minimum) {
    return refuse(`Select at least ${minimum} notes, or none to use them all`);
  }
  if (ids.length > MAX_AI_NOTES) {
    return refuse(`The AI works with up to ${MAX_AI_NOTES} notes at a time. Select fewer notes.`);
  }
  if (ids.length < minimum) {
    return refuse(
      minimum === 1 ? 'Write on a note first' : `Write on at least ${minimum} notes first`,
    );
  }
  const chosen = selected.length > 0;
  const line =
    ids.length === 1
      ? `Uses the ${chosen ? 'selected note' : 'only note on the board'}`
      : chosen
        ? `Uses the ${ids.length} selected notes`
        : `Uses all ${ids.length} notes on the board`;
  return { ids, line, usable: true };
}

const count = (amount: number, word: string) => `${amount} ${word}${amount === 1 ? '' : 's'}`;

/** "grouped 24 notes into 5 groups" */
export function describeEdit({ kind, created, moved }: AiEdit): string {
  if (kind === 'cluster') {
    return `grouped ${count(moved.length, 'note')} into ${count(created.length, 'group')}`;
  }
  return kind === 'diagram' ? 'added a diagram' : 'added a summary';
}
