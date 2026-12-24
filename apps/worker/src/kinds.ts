// What is particular to each kind of job: what it reads, what it asks, and what it then makes.
import {
  aiDiagramBodySchema,
  aiIdeasBodySchema,
  aiNotesBodySchema,
  isReviewable,
  type AiEditRequest,
  type AiJobKind,
  type BoardObject,
} from '@mirro/shared';

import { buildClusterRequest, checkCluster } from './actions/cluster';
import { buildCritiqueRequest, checkCritique } from './actions/critique';
import { buildDiagramRequest, checkDiagram } from './actions/diagram';
import { buildIdeasRequest, checkIdeas } from './actions/ideas';
import { buildSummaryRequest, checkSummary } from './actions/summary';
import type { Checked } from './ask';
import { layoutDiagram } from './diagram-layout';
import { layoutIdeas } from './ideas-layout';
import { layoutGroups } from './layout';
import type { LLMRequest } from './llm';
import { layoutSummary } from './summary-layout';

/** A failure whose message is written for the user. */
export class JobFailure extends Error {}

export interface Context {
  /** The job's stored input. */
  input: unknown;
  readBoard(): Promise<BoardObject[]>;
  /** The objects that have an open comment by the AI. */
  commentedIds(): Promise<Set<string>>;
  /** Asks the model, and moves the job's progress on before and after. */
  ask<T>(request: Omit<LLMRequest, 'model'>, check: (answer: unknown) => Checked<T>): Promise<T>;
}

export interface AiComment {
  objectId: string;
  x: number;
  y: number;
  body: string;
}

/** What a job ends in: a change to the board, or comments beside it. */
export type Plan = { result: Record<string, number> } & (
  Pick<AiEditRequest, 'kind' | 'create' | 'move'> | { comments: AiComment[] }
);

export interface Kind {
  failures: { bad_output: string; too_large: string };
  /**
   * Returns what turns the answer into an edit. It gets the board as it is by then, which went on
   * while the model was thinking.
   */
  run(context: Context): Promise<(board: BoardObject[]) => Plan>;
}

const NOTES_TOO_LONG = 'These notes are too long for one request. Select fewer notes.';
const CANNOT_DRAW =
  'The AI can only draw diagrams, such as a flowchart or how parts of a system connect. ' +
  'Describe the steps or the parts.';

/** The chosen objects that are still on the board. */
function chosen(board: BoardObject[], input: unknown): BoardObject[] {
  const parsed = aiNotesBodySchema.safeParse(input);
  if (!parsed.success) throw new Error('The job input is not valid');
  const ids = new Set(parsed.data.objectIds);
  return board.filter((object) => ids.has(object.id));
}

/** The chosen notes that are still on the board and say something. */
const chosenNotes = (board: BoardObject[], input: unknown) =>
  chosen(board, input).filter((object) => object.type === 'sticky' && object.text.trim());

const cluster: Kind = {
  failures: {
    bad_output: 'The AI could not group these notes. Nothing was changed. Please try again.',
    too_large: NOTES_TOO_LONG,
  },
  async run({ input, readBoard, ask }) {
    const tooFew = 'There are not enough notes with text to group.';
    const notes = chosenNotes(await readBoard(), input);
    if (notes.length < 2) throw new JobFailure(tooFew);
    const { request, aliases } = buildClusterRequest(notes);
    const answer = await ask(request, (raw) => checkCluster(raw, aliases));

    return (board) => {
      const current = new Map(chosenNotes(board, input).map((note) => [note.id, note]));
      const groups = answer
        .map(({ title, notes }) => ({
          title,
          notes: notes.flatMap((note) => current.get(note.id) ?? []),
        }))
        .filter((group) => group.notes.length > 0);
      if (groups.length === 0) throw new JobFailure(tooFew);
      const edit = layoutGroups(groups, board);
      return {
        kind: 'cluster',
        ...edit,
        result: { groups: edit.create.length, notes: edit.move.length },
      };
    };
  },
};

const diagram: Kind = {
  failures: {
    bad_output: 'The AI could not draw this. Nothing was changed. Please try again.',
    too_large: 'This description is too long. Shorten it.',
  },
  async run({ input, ask }) {
    const parsed = aiDiagramBodySchema.safeParse(input);
    if (!parsed.success) throw new Error('The job input is not valid');
    const { text, at } = parsed.data;
    const answer = await ask(buildDiagramRequest(text), checkDiagram);
    if (!answer) throw new JobFailure(CANNOT_DRAW);

    return (board) => ({
      kind: 'diagram',
      ...layoutDiagram(answer, at, board),
      result: { nodes: answer.nodes.length, edges: answer.edges.length },
    });
  },
};

const summary: Kind = {
  failures: {
    bad_output: 'The AI could not summarise these notes. Nothing was changed. Please try again.',
    too_large: NOTES_TOO_LONG,
  },
  async run({ input, readBoard, ask }) {
    const nothing = 'There are no notes with text to summarise.';
    const notes = chosenNotes(await readBoard(), input);
    if (notes.length === 0) throw new JobFailure(nothing);
    const answer = await ask(buildSummaryRequest(notes), checkSummary);

    return (board) => {
      const current = chosenNotes(board, input);
      if (current.length === 0) throw new JobFailure(nothing);
      return {
        kind: 'summary',
        ...layoutSummary(answer, current, board),
        result: { actions: answer.actions.length },
      };
    };
  },
};

const critique: Kind = {
  failures: {
    bad_output: 'The AI could not review this. Nothing was changed. Please try again.',
    too_large: 'These items are too long for one request. Select fewer items.',
  },
  async run({ input, readBoard, commentedIds, ask }) {
    const nothing = 'There is nothing with text to review.';
    const board = await readBoard();
    const items = chosen(board, input).filter(isReviewable);
    if (items.length === 0) throw new JobFailure(nothing);
    const commented = await commentedIds();
    if (items.every((item) => commented.has(item.id))) {
      throw new JobFailure(
        'Mirro AI already has an open comment on everything here. ' +
          'Resolve those comments to get new ones.',
      );
    }
    const connectors = board.filter((object) => object.type === 'connector');
    const { request, aliases } = buildCritiqueRequest(items, connectors, commented);
    const answer = await ask(request, (raw) => checkCritique(raw, aliases, commented));
    // A sound answer, so the backup model is not asked.
    if (answer.length === 0) throw new JobFailure('The AI found nothing to comment on.');

    return (board) => {
      const current = new Map(
        chosen(board, input)
          .filter(isReviewable)
          .map((item) => [item.id, item]),
      );
      const comments = answer.flatMap(({ objectId, text }) => {
        const item = current.get(objectId);
        return item ? [{ objectId, x: item.x + item.w, y: item.y, body: text }] : [];
      });
      if (comments.length === 0) throw new JobFailure(nothing);
      return { comments, result: { comments: comments.length } };
    };
  },
};

const ideas: Kind = {
  failures: {
    bad_output: 'The AI could not make notes from this. Nothing was changed. Please try again.',
    too_large: 'This text is too long. Shorten it.',
  },
  async run({ input, ask }) {
    const parsed = aiIdeasBodySchema.safeParse(input);
    if (!parsed.success) throw new Error('The job input is not valid');
    const { text, at } = parsed.data;
    const answer = await ask(buildIdeasRequest(text), checkIdeas);
    // A sound answer, so the backup model is not asked.
    if (answer.length === 0) throw new JobFailure('The AI found no ideas in this text.');

    return (board) => ({
      kind: 'ideas',
      ...layoutIdeas(answer, at, board),
      result: { notes: answer.length },
    });
  },
};

export const KINDS: Record<AiJobKind, Kind> = { cluster, diagram, summary, critique, ideas };
