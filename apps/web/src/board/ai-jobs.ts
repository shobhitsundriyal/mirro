// The rules of the AI features that need no React: merging news about jobs, choosing which notes
// a request uses, and wording what an edit did.
import {
  aiJobSchema,
  aiJobsResponseSchema,
  isReviewable,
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
  critique: 'Reviewing the board…',
  ideas: 'Writing notes…',
};

export const progressText = ({ kind, status }: Pick<AiJob, 'kind' | 'status'>): string =>
  status === 'queued' ? 'Waiting for the AI…' : DOING[kind];

/** A text box of the panel: what is in it, and the job it was last sent with. */
export interface Prompt {
  text: string;
  sent: { jobId: string; text: string } | null;
}

/**
 * Empties the box once its job has made something, unless it has been changed since. A failure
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

/** What a request can be made from, and the words for it. */
interface Source {
  counts: (object: BoardObject) => boolean;
  noun: 'note' | 'item';
  /** Said of everything on the board that counts. */
  onBoard: string;
  nothing: string;
}

/**
 * The selected objects, or all on the board when none is selected, of those that count.
 * `minimum` is the fewest the request makes sense with.
 */
function toUse(
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  minimum: number,
  { counts, noun, onBoard, nothing }: Source,
): NotesToUse {
  const all = objects.filter(counts);
  const wanted = new Set(selectedIds);
  const selected = all.filter((object) => wanted.has(object.id));
  const used = selected.length > 0 ? selected : all;
  const ids = used.map((object) => object.id);
  const refuse = (line: string): NotesToUse => ({ ids, line, usable: false });

  if (selected.length > 0 && selected.length < minimum) {
    return refuse(`Select at least ${minimum} ${noun}s, or none to use them all`);
  }
  if (ids.length > MAX_AI_NOTES) {
    return refuse(
      `The AI works with up to ${MAX_AI_NOTES} ${noun}s at a time. Select fewer ${noun}s.`,
    );
  }
  if (ids.length < minimum) return refuse(nothing);
  const chosen = selected.length > 0;
  const line =
    ids.length === 1
      ? `Uses the ${chosen ? `selected ${noun}` : `only ${noun} ${onBoard}`}`
      : chosen
        ? `Uses the ${ids.length} selected ${noun}s`
        : `Uses all ${ids.length} ${noun}s ${onBoard}`;
  return { ids, line, usable: true };
}

/** For grouping and summarising. Blank notes never count. */
export const notesToUse = (
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
  minimum: number,
): NotesToUse =>
  toUse(objects, selectedIds, minimum, {
    counts: (object) => object.type === 'sticky' && object.text.trim() !== '',
    noun: 'note',
    onBoard: 'on the board',
    nothing: minimum === 1 ? 'Write on a note first' : `Write on at least ${minimum} notes first`,
  });

/** For a critique: notes, shapes, text and frames that say something. */
export const itemsToUse = (
  objects: readonly BoardObject[],
  selectedIds: readonly string[],
): NotesToUse =>
  toUse(objects, selectedIds, 1, {
    counts: isReviewable,
    noun: 'item',
    onBoard: 'with text on the board',
    nothing: 'Write something on the board first',
  });

const count = (amount: number, word: string) => `${amount} ${word}${amount === 1 ? '' : 's'}`;

/** "grouped 24 notes into 5 groups" */
export function describeEdit({ kind, created, moved }: AiEdit): string {
  if (kind === 'cluster') {
    return `grouped ${count(moved.length, 'note')} into ${count(created.length, 'group')}`;
  }
  if (kind === 'ideas') return `added ${count(created.length, 'note')}`;
  return kind === 'diagram' ? 'added a diagram' : 'added a summary';
}
