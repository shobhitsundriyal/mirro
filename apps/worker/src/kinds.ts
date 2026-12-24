// What is particular to each kind of job: what it reads, what it asks, and what it then makes.
import {
  aiDiagramBodySchema,
  aiNotesBodySchema,
  type AiEditRequest,
  type AiJobKind,
  type BoardObject,
} from '@mirro/shared';

import { buildClusterRequest, checkCluster } from './actions/cluster';
import { buildDiagramRequest, checkDiagram } from './actions/diagram';
import { buildSummaryRequest, checkSummary } from './actions/summary';
import type { Checked } from './ask';
import { layoutDiagram } from './diagram-layout';
import { layoutGroups } from './layout';
import type { LLMRequest } from './llm';
import { layoutSummary } from './summary-layout';

/** A failure whose message is written for the user. */
export class JobFailure extends Error {}

export interface Context {
  /** The job's stored input. */
  input: unknown;
  readBoard(): Promise<BoardObject[]>;
  /** Asks the model, and moves the job's progress on before and after. */
  ask<T>(request: Omit<LLMRequest, 'model'>, check: (answer: unknown) => Checked<T>): Promise<T>;
}

export type Plan = Pick<AiEditRequest, 'create' | 'move'> & { result: Record<string, number> };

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

/** The chosen notes that are still on the board and say something. */
function chosenNotes(board: BoardObject[], input: unknown): BoardObject[] {
  const parsed = aiNotesBodySchema.safeParse(input);
  if (!parsed.success) throw new Error('The job input is not valid');
  const ids = new Set(parsed.data.objectIds);
  return board.filter(
    (object) => object.type === 'sticky' && ids.has(object.id) && object.text.trim(),
  );
}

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
      return { ...edit, result: { groups: edit.create.length, notes: edit.move.length } };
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
        ...layoutSummary(answer, current, board),
        result: { actions: answer.actions.length },
      };
    };
  },
};

export const KINDS: Record<AiJobKind, Kind> = { cluster, diagram, summary };
