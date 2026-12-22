// The only module that knows how a board is laid out inside its Y.Doc.
import { generateKeyBetween } from 'fractional-indexing';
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
      createdBy,
      createdAt: Date.now(),
    });
    const map: YObject = new Y.Map();
    for (const [key, value] of Object.entries(object)) {
      map.set(key, key === 'text' ? new Y.Text(object.text) : value);
    }
    objects.set(objectId, map);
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
