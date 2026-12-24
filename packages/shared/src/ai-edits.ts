// Applying an AI result to a board, and undoing it. Every editor can undo it, because the record of
// what changed is in the doc itself.
import * as Y from 'yjs';

import { aiEditSchema, type AiEdit } from './ai';
import {
  createObject,
  getAiEditsMap,
  getObjectsMap,
  InvalidObjectError,
  readObject,
  type YObject,
} from './board';
import type { AiEditRequest } from './internal';
import { createObjectInputSchema, type ConnectorEnd } from './objects';

/** The records kept. Older ones are dropped, so that they do not grow the board for ever. */
export const MAX_AI_EDITS = 20;

const placeSchema = aiEditSchema.shape.moved.element.shape.after;

type Issues = InvalidObjectError['issues'];
type Move = AiEdit['moved'][number];

/** Throws every problem with the edit at once. Yjs cannot roll back, so this runs before any write. */
function checkEdit(objects: Y.Map<YObject>, edit: AiEditRequest): void {
  const issues: Issues = [];
  const created = new Map(edit.create.map(({ id, object }) => [id, object]));
  const isFrame = (id: string) =>
    created.get(id)?.type === 'frame' || objects.get(id)?.get('type') === 'frame';
  const checkParent = (id: string, parentId: string | null | undefined, path: PropertyKey[]) => {
    if (!parentId || (parentId !== id && isFrame(parentId))) return;
    issues.push({ path, message: 'Not a frame on the board' });
  };

  const seen = new Set<string>();
  edit.create.forEach(({ id, object }, i) => {
    if (seen.has(id) || objects.has(id)) {
      issues.push({ path: ['create', i, 'id'], message: 'Already exists' });
    }
    seen.add(id);
    const result = createObjectInputSchema.safeParse(object);
    if (!result.success) {
      for (const issue of result.error.issues) {
        issues.push({ ...issue, path: ['create', i, 'object', ...issue.path] });
      }
      return;
    }
    checkParent(id, object.parentId, ['create', i, 'object', 'parentId']);
    for (const end of ['from', 'to'] as const) {
      const target = object[end]?.objectId;
      if (target !== undefined && !created.has(target) && !objects.has(target)) {
        issues.push({ path: ['create', i, 'object', end, 'objectId'], message: 'No such object' });
      }
    }
  });

  const moved = new Set<string>();
  edit.move.forEach((move, i) => {
    if (moved.has(move.id)) issues.push({ path: ['move', i, 'id'], message: 'Moved twice' });
    moved.add(move.id);
    const result = placeSchema.safeParse(move);
    if (!result.success) {
      for (const issue of result.error.issues) {
        issues.push({ ...issue, path: ['move', i, ...issue.path] });
      }
      return;
    }
    checkParent(move.id, move.parentId, ['move', i, 'parentId']);
  });

  if (issues.length > 0) throw new InvalidObjectError(issues);
}

/** The moves whose object is still there and readable, with where it is now. */
function plannedMoves(objects: Y.Map<YObject>, edit: AiEditRequest): Move[] {
  return edit.move.flatMap(({ id, x, y, parentId }) => {
    const live = objects.get(id);
    const object = live instanceof Y.Map ? readObject(live) : null;
    if (!object) return [];
    const before = { x: object.x, y: object.y, parentId: object.parentId };
    return [{ id, before, after: { x, y, parentId } }];
  });
}

/** Drops the oldest records, keeping `jobId`, which may share its time with another. */
function prune(edits: Y.Map<unknown>, jobId: string): void {
  const age = (value: unknown) => aiEditSchema.safeParse(value).data?.createdAt ?? -1;
  [...edits.entries()]
    .filter(([key]) => key !== jobId)
    .sort(([, a], [, b]) => age(b) - age(a))
    .slice(MAX_AI_EDITS - 1)
    .forEach(([key]) => edits.delete(key));
}

/** Applies the edit and writes its record in one transaction. False if this job was applied before. */
export function applyAiEdit(doc: Y.Doc, edit: AiEditRequest, origin: unknown): boolean {
  const objects = getObjectsMap(doc);
  const edits = getAiEditsMap(doc);
  if (edits.has(edit.jobId)) return false;

  checkEdit(objects, edit);
  const moved = plannedMoves(objects, edit);
  const record = aiEditSchema.safeParse({
    kind: edit.kind,
    requestedBy: edit.requestedBy,
    createdAt: Date.now(),
    created: edit.create.map(({ id, object }) => ({ id, text: object.text })),
    moved,
    undone: false,
  });
  if (!record.success) throw new InvalidObjectError(record.error.issues);

  doc.transact(() => {
    const createdBy = edit.requestedBy?.id ?? 'ai';
    for (const { id, object } of edit.create) createObject(doc, object, { id, createdBy, origin });
    for (const { id, after } of moved) {
      const object = objects.get(id)!;
      for (const [key, value] of Object.entries(after)) {
        if (object.get(key) !== value) object.set(key, value);
      }
    }
    edits.set(edit.jobId, record.data);
    prune(edits, edit.jobId);
  }, origin);

  return true;
}

/** Valid records, newest first. */
export function listAiEdits(doc: Y.Doc): (AiEdit & { jobId: string })[] {
  return [...getAiEditsMap(doc).entries()]
    .flatMap(([jobId, value]) => {
      const result = aiEditSchema.safeParse(value);
      return result.success ? [{ ...result.data, jobId }] : [];
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

const textOf = (object: YObject) => {
  const text = object.get('text');
  return text instanceof Y.Text ? text.toString() : text;
};

const endsOf = (object: YObject) =>
  (['from', 'to'] as const).map(
    (end) => (object.get(end) as Partial<ConnectorEnd> | null | undefined)?.objectId,
  );

/** What the undo removes: what the AI made and nobody wrote on, and the connectors left hanging. */
function doomedBy(objects: Y.Map<YObject>, record: AiEdit): Set<string> {
  const doomed = new Set<string>();
  const editedConnectors: string[] = [];
  for (const { id, text } of record.created) {
    const object = objects.get(id);
    if (!(object instanceof Y.Map)) continue;
    if (textOf(object) === text) doomed.add(id);
    else if (object.get('type') === 'connector') editedConnectors.push(id);
  }
  // A connector someone labelled stays only while both its ends do.
  for (const id of editedConnectors) {
    if (endsOf(objects.get(id)!).some((end) => !end || !objects.has(end))) doomed.add(id);
  }

  // Repeats, because a connector may hang from another connector.
  let size = -1;
  while (size !== doomed.size) {
    size = doomed.size;
    for (const [id, object] of objects) {
      if (!(object instanceof Y.Map) || object.get('type') !== 'connector') continue;
      if (endsOf(object).some((end) => end !== undefined && doomed.has(end))) doomed.add(id);
    }
  }
  return doomed;
}

/** Takes the edit back, keeping what people changed since. False if there is nothing to undo. */
export function undoAiEdit(doc: Y.Doc, jobId: string, origin: unknown): boolean {
  const edits = getAiEditsMap(doc);
  const parsed = aiEditSchema.safeParse(edits.get(jobId));
  if (!parsed.success || parsed.data.undone) return false;
  const record = parsed.data;
  const objects = getObjectsMap(doc);
  const doomed = doomedBy(objects, record);
  const survivingFrame = (id: string) =>
    !doomed.has(id) && objects.get(id)?.get('type') === 'frame';

  // Everything is read from the board as it is now, and written afterwards.
  const writes = new Map<string, Record<string, unknown>>();
  for (const [id, object] of objects) {
    if (doomed.has(id) || !(object instanceof Y.Map)) continue;
    const parentId = object.get('parentId');
    // Whoever put it in a frame that is going away, it must not be left pointing at nothing.
    if (typeof parentId === 'string' && doomed.has(parentId)) writes.set(id, { parentId: null });
  }
  for (const { id, before, after } of record.moved) {
    const object = objects.get(id);
    if (doomed.has(id) || !(object instanceof Y.Map)) continue;
    const write = writes.get(id) ?? {};
    const parentGoes = 'parentId' in write;
    // As a pair, so that a move by a person is never half undone.
    const unmoved = object.get('x') === after.x && object.get('y') === after.y;
    if (unmoved) Object.assign(write, { x: before.x, y: before.y });
    if ((object.get('parentId') ?? null) === after.parentId && (unmoved || parentGoes)) {
      write.parentId = before.parentId && survivingFrame(before.parentId) ? before.parentId : null;
    }
    writes.set(id, write);
  }

  doc.transact(() => {
    for (const [id, write] of writes) {
      const object = objects.get(id)!;
      for (const [key, value] of Object.entries(write)) {
        if (object.get(key) !== value) object.set(key, value);
      }
    }
    for (const id of doomed) objects.delete(id);
    edits.set(jobId, { ...record, undone: true });
  }, origin);

  return true;
}
