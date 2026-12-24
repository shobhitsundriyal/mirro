// The only module that knows how a board is laid out inside its Y.Doc.
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';
import * as Y from 'yjs';
import type { z } from 'zod';

import {
  boardObjectSchema,
  createObjectInputSchema,
  objectTypeSchema,
  typeRuleIssues,
  updateObjectInputSchema,
  type BoardObject,
  type ConnectorEnd,
  type CreateObjectInput,
  type UpdateObjectInput,
} from './objects';

export type YObject = Y.Map<unknown>;

export const getObjectsMap = (doc: Y.Doc): Y.Map<YObject> => doc.getMap<YObject>('objects');
export const getMetaMap = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('meta');
export const getAiEditsMap = (doc: Y.Doc): Y.Map<unknown> => doc.getMap('aiEdits');

/** Thrown when a create or update would produce an invalid object. */
export class InvalidObjectError extends Error {
  readonly issues: { path: PropertyKey[]; message: string }[];

  constructor(issues: { path: PropertyKey[]; message: string }[]) {
    super(issues.map((i) => `${i.path.join('.') || '(object)'}: ${i.message}`).join('; '));
    this.name = 'InvalidObjectError';
    this.issues = issues;
  }
}

function validate<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new InvalidObjectError(result.error.issues);
  return result.data;
}

function nextZ(objects: Y.Map<YObject>): string {
  let top: string | null = null;
  let next = generateKeyBetween(null, null);
  for (const object of objects.values()) {
    const key = object.get('z');
    if (typeof key !== 'string' || (top !== null && key <= top)) continue;
    try {
      next = generateKeyBetween(key, null);
      top = key;
    } catch {
      // Not a fractional-indexing key (written by a misbehaving client): ignore it.
    }
  }
  return next;
}

/** The object's fields, without optional ones that are present but undefined. */
const fieldsOf = (object: BoardObject) =>
  Object.entries(object).filter(([, value]) => value !== undefined);

function toYObject(object: BoardObject): YObject {
  const map: YObject = new Y.Map();
  for (const [key, value] of fieldsOf(object)) {
    map.set(key, key === 'text' ? new Y.Text(object.text) : value);
  }
  return map;
}

export function createObject(
  doc: Y.Doc,
  input: CreateObjectInput,
  { createdBy, origin, id }: { createdBy: string; origin: unknown; id?: string },
): string {
  const data = validate(createObjectInputSchema, input);
  const objectId = id ?? crypto.randomUUID();
  const objects = getObjectsMap(doc);

  if (objects.has(objectId)) {
    throw new InvalidObjectError([{ path: ['id'], message: 'Already exists' }]);
  }

  doc.transact(() => {
    const object = validate(boardObjectSchema, {
      id: objectId,
      type: data.type,
      variant: data.variant ?? 'default',
      x: data.x,
      y: data.y,
      w: data.w,
      h: data.h,
      rotation: data.rotation ?? 0,
      fill: data.fill ?? null,
      stroke: data.stroke ?? null,
      z: data.z ?? nextZ(objects),
      text: data.text,
      parentId: data.parentId ?? null,
      from: data.from ?? null,
      to: data.to ?? null,
      ...(data.points && { points: data.points }),
      createdBy,
      createdAt: Date.now(),
    });
    objects.set(objectId, toYObject(object));
  }, origin);

  return objectId;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** Replaces only the differing middle, so concurrent typing elsewhere merges. */
function editText(text: Y.Text, next: string): void {
  const prev = text.toString();
  if (prev === next) return;
  const max = Math.min(prev.length, next.length);

  let start = 0;
  while (start < max && prev[start] === next[start]) start++;
  if (start > 0 && isHighSurrogate(prev.charCodeAt(start - 1))) start--;

  let end = 0;
  while (end < max - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++;
  if (end > 0 && isLowSurrogate(prev.charCodeAt(prev.length - end))) end--;

  const removed = prev.length - start - end;
  const added = next.slice(start, next.length - end);
  if (removed > 0) text.delete(start, removed);
  if (added) text.insert(start, added);
}

function sameValue(a: unknown, b: ConnectorEnd | string | number | null): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  const end = a as Partial<ConnectorEnd>;
  return end.objectId === b.objectId && end.anchor === b.anchor;
}

/** Returns false if there is no such object. */
export function updateObject(
  doc: Y.Doc,
  id: string,
  patch: UpdateObjectInput,
  origin: unknown,
): boolean {
  const data = validate(updateObjectInputSchema, patch);
  const object = getObjectsMap(doc).get(id);
  if (!(object instanceof Y.Map)) return false;

  const type = validate(objectTypeSchema, object.get('type'));
  const issues = typeRuleIssues(type, data);
  if (issues.length > 0) throw new InvalidObjectError(issues);

  doc.transact(() => {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue;
      const current = object.get(key);
      if (key === 'text' && current instanceof Y.Text) {
        editText(current, value as string);
      } else if (key === 'text') {
        object.set(key, new Y.Text(value as string));
      } else if (!sameValue(current, value)) {
        object.set(key, value);
      }
    }
  }, origin);

  return true;
}

/** Returns false if there is no such object. */
export function deleteObject(doc: Y.Doc, id: string, origin: unknown): boolean {
  const objects = getObjectsMap(doc);
  if (!objects.has(id)) return false;
  doc.transact(() => objects.delete(id), origin);
  return true;
}

export function readObject(object: YObject): BoardObject | null {
  const result = boardObjectSchema.safeParse(object.toJSON());
  return result.success ? result.data : null;
}

// Plain `<`, not localeCompare: fractional-indexing keys are ordered by char code.
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Valid objects, back to front. Ties in z (concurrent creates) are broken by id. */
export function listObjects(doc: Y.Doc): BoardObject[] {
  const result: BoardObject[] = [];
  for (const value of getObjectsMap(doc).values()) {
    const object = value instanceof Y.Map ? readObject(value) : null;
    if (object) result.push(object);
  }
  return result.sort((a, b) => compare(a.z, b.z) || compare(a.id, b.id));
}

export type ReorderDirection = 'front' | 'forward' | 'backward' | 'back';

/** The area an object covers, or null for a connector, whose path is not stored. */
export function boundsOf({ type, x, y, w, h, rotation }: BoardObject) {
  if (type === 'connector') return null;
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // Rotation is about the top-left corner.
  const xs = [0, w * cos, -h * sin, w * cos - h * sin];
  const ys = [0, w * sin, h * cos, w * sin + h * cos];
  return {
    left: x + Math.min(...xs),
    right: x + Math.max(...xs),
    top: y + Math.min(...ys),
    bottom: y + Math.max(...ys),
  };
}

function overlaps(a: BoardObject, b: BoardObject): boolean {
  const p = boundsOf(a);
  const q = boundsOf(b);
  if (!p || !q) return true;
  return p.left <= q.right && q.left <= p.right && p.top <= q.bottom && q.top <= p.bottom;
}

/** Moves the selection just past the next object above it that it overlaps. */
function stepUp(stack: BoardObject[], selected: Set<string>): BoardObject[] {
  const below: BoardObject[] = [];
  for (const [index, object] of stack.entries()) {
    if (selected.has(object.id)) below.push(object);
    else if (below.some((other) => overlaps(other, object))) {
      const passed = stack.slice(0, index + 1).filter((o) => !selected.has(o.id));
      return [...passed, ...below, ...stack.slice(index + 1)];
    }
  }
  return stack;
}

function arrange(
  stack: BoardObject[],
  selected: Set<string>,
  direction: ReorderDirection,
): BoardObject[] {
  const chosen = stack.filter((object) => selected.has(object.id));
  const others = stack.filter((object) => !selected.has(object.id));
  switch (direction) {
    case 'front':
      return [...others, ...chosen];
    case 'back':
      return [...chosen, ...others];
    case 'forward':
      return stepUp(stack, selected);
    case 'backward':
      return stepUp([...stack].reverse(), selected).reverse();
  }
}

/** `count` keys strictly between two others, or null if the pair leaves no room or is invalid. */
function keysBetween(low: string | null, high: string | null, count: number): string[] | null {
  try {
    const keys = generateNKeysBetween(low, high, count);
    const ordered = [low, ...keys, high].filter((key) => key !== null);
    return ordered.every((key, i) => i === 0 || ordered[i - 1]! < key) ? keys : null;
  } catch {
    return null;
  }
}

/**
 * New z keys that put the stack in this order, rewriting as few as it can: the moved objects, and
 * neighbours only where equal or invalid keys leave no room between them.
 */
function rekey(order: BoardObject[], moved: Set<string>): Map<string, string> {
  const dirty = order.map((object) => moved.has(object.id));
  const result = new Map<string, string>();
  let start = 0;
  while (start < order.length) {
    if (!dirty[start]) {
      start++;
      continue;
    }
    let first = start;
    let end = start + 1;
    let keys: string[] | null = null;
    while (!keys) {
      while (end < order.length && dirty[end]) end++;
      const low = order[first - 1];
      const lowKey = low ? (result.get(low.id) ?? low.z) : null;
      keys = keysBetween(lowKey, order[end]?.z ?? null, end - first);
      if (keys) break;
      // Widen the run, upwards first.
      if (end < order.length) dirty[end] = true;
      else {
        first--;
        dirty[first] = true;
        while (first > 0 && dirty[first - 1]) first--;
      }
    }
    keys.forEach((key, i) => result.set(order[first + i]!.id, key));
    start = end;
  }
  return result;
}

/**
 * Changes the stacking order of the given objects, which keep their order among themselves.
 * Frames are always drawn beneath everything else, so they are a stack of their own.
 * Returns false if nothing had to change.
 */
export function reorderObjects(
  doc: Y.Doc,
  ids: readonly string[],
  direction: ReorderDirection,
  origin: unknown,
): boolean {
  const selected = new Set(ids);
  const all = listObjects(doc);
  const changes = new Map<string, string>();

  for (const stack of [
    all.filter((object) => object.type === 'frame'),
    all.filter((object) => object.type !== 'frame'),
  ]) {
    const order = arrange(stack, selected, direction);
    if (order.every((object, i) => object === stack[i])) continue;
    for (const [id, key] of rekey(order, selected)) changes.set(id, key);
  }
  if (changes.size === 0) return false;

  const objects = getObjectsMap(doc);
  doc.transact(() => {
    for (const [id, key] of changes) objects.get(id)?.set('z', key);
  }, origin);
  return true;
}

/** The objects stored in an encoded Yjs state, such as a saved version. */
export function decodeBoardState(state: Uint8Array): BoardObject[] {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return listObjects(doc);
  } finally {
    doc.destroy();
  }
}

const samePoints = (a: unknown, b: number[]) =>
  Array.isArray(a) && a.length === b.length && b.every((value, i) => a[i] === value);

/** The writes that turn a live object into `target`, which has the same type. */
function fieldChanges(object: YObject, target: BoardObject): (() => void)[] {
  const wanted = new Map<string, unknown>(fieldsOf(target));
  const changes: (() => void)[] = [];
  for (const key of object.keys()) {
    if (!wanted.has(key)) changes.push(() => object.delete(key));
  }
  for (const [key, value] of wanted) {
    const current = object.get(key);
    if (key === 'text' && current instanceof Y.Text) {
      if (current.toString() !== value) changes.push(() => editText(current, value as string));
    } else if (key === 'text') {
      changes.push(() => object.set(key, new Y.Text(value as string)));
    } else if (
      key === 'points'
        ? !samePoints(current, value as number[])
        : !sameValue(current, value as ConnectorEnd | string | number | null)
    ) {
      changes.push(() => object.set(key, value));
    }
  }
  return changes;
}

/**
 * Makes the board's objects equal to `target` in one forward transaction: history is not rewritten,
 * so other clients' edits still merge and the whole restore can be undone. Throws
 * InvalidObjectError before changing anything. Returns false if nothing differed.
 */
export function restoreObjects(
  doc: Y.Doc,
  target: readonly BoardObject[],
  origin: unknown,
): boolean {
  const wanted = new Map(
    target.map((object) => {
      const valid = validate(boardObjectSchema, object);
      return [valid.id, valid];
    }),
  );
  const objects = getObjectsMap(doc);
  const changes: (() => void)[] = [];

  for (const id of objects.keys()) {
    if (!wanted.has(id)) changes.push(() => objects.delete(id));
  }
  for (const [id, object] of wanted) {
    const live = objects.get(id);
    if (live instanceof Y.Map && live.get('type') === object.type) {
      changes.push(...fieldChanges(live, object));
    } else {
      changes.push(() => objects.set(id, toYObject(object)));
    }
  }
  if (changes.length === 0) return false;

  doc.transact(() => changes.forEach((change) => change()), origin);
  return true;
}
