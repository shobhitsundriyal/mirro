// Every edit the user makes goes through here, under one origin, so Y.UndoManager can
// undo the user's own changes and nobody else's.
import {
  clearLeft,
  createObject,
  deleteObject,
  getObjectsMap,
  listObjects,
  reorderObjects,
  restoreObjects,
  undoAiEdit,
  updateObject,
  type BoardObject,
  type CreateObjectInput,
  type ConnectorEnd,
  type ObjectType,
  type ReorderDirection,
  type UpdateObjectInput,
  type Variant,
  OBJECT_VARIANTS,
} from '@mirro/shared';
import type * as Y from 'yjs';

import { boxOf, centreOf, containsPoint, type Box, type Point } from './geometry';
import { templateSize, type Template } from './templates';
import { createPathCache, paintedBounds } from './viewport';

export const LOCAL_ORIGIN = 'local-edit';

export const DEFAULT_SIZE: Record<
  Exclude<ObjectType, 'connector' | 'draw'>,
  { w: number; h: number; text: string }
> = {
  sticky: { w: 200, h: 160, text: '' },
  rect: { w: 160, h: 100, text: '' },
  ellipse: { w: 140, h: 100, text: '' },
  text: { w: 200, h: 40, text: 'Text' },
  frame: { w: 420, h: 300, text: 'Frame' },
};

/** The variants whose proportions differ from their type's: a circle's sides are equal. */
const VARIANT_SIZE: Partial<Record<Variant, { w: number; h: number }>> = {
  circle: { w: 100, h: 100 },
  actor: { w: 60, h: 110 },
};

/** The variant each shape tool places. */
export interface ShapeChoice {
  rect: (typeof OBJECT_VARIANTS)['rect'][number];
  ellipse: (typeof OBJECT_VARIANTS)['ellipse'][number];
}

/** The topmost frame under a point. `objects` is back to front, as listObjects returns it. */
export function frameAt(objects: readonly BoardObject[], point: Point): BoardObject | undefined {
  return objects.findLast(
    (object) => object.type === 'frame' && containsPoint(boxOf(object), point),
  );
}

/** Items in no frame whose centre is inside this one. */
export function looseInside(objects: readonly BoardObject[], frame: BoardObject): BoardObject[] {
  return objects.filter(
    (object) =>
      !object.parentId &&
      object.type !== 'frame' &&
      object.type !== 'connector' &&
      containsPoint(boxOf(frame), centreOf(object)),
  );
}

/** Every object that moves with the grabbed ones: a frame carries its children. */
export function movingSet(objects: readonly BoardObject[], grabbed: readonly string[]): string[] {
  const result = new Set(grabbed);
  const frames = new Set(
    objects.filter((o) => o.type === 'frame' && result.has(o.id)).map((o) => o.id),
  );
  for (const object of objects) {
    if (object.parentId && frames.has(object.parentId)) result.add(object.id);
  }
  return [...result];
}

/** For each of these ids that is a frame, sticks the loose items inside it. */
function adoptLooseItems(doc: Y.Doc, ids: readonly string[]): void {
  const objects = listObjects(doc);
  const adopted = new Set<string>();
  for (const frame of objects) {
    if (frame.type !== 'frame' || !ids.includes(frame.id)) continue;
    for (const object of looseInside(objects, frame)) {
      // Where two of the frames overlap, the lower one has it already.
      if (adopted.has(object.id)) continue;
      adopted.add(object.id);
      updateObject(doc, object.id, { parentId: frame.id }, LOCAL_ORIGIN);
    }
  }
}

/** Creates an item, stuck to the frame under its centre; a new frame takes in what it covers. */
function createItem(doc: Y.Doc, input: CreateObjectInput, createdBy: string): string {
  let id = '';
  doc.transact(() => {
    const parentId =
      input.type === 'frame'
        ? null
        : (frameAt(listObjects(doc), centreOf({ ...input, rotation: 0 }))?.id ?? null);
    id = createObject(doc, { ...input, parentId }, { createdBy, origin: LOCAL_ORIGIN });
    if (input.type === 'frame') adoptLooseItems(doc, [id]);
  }, LOCAL_ORIGIN);
  return id;
}

export function createShape(
  doc: Y.Doc,
  type: Exclude<ObjectType, 'connector' | 'draw'>,
  /** The centre, for the default size, or the whole box. */
  at: Point | Box,
  createdBy: string,
  /** New notes are lime; 'default' is the yellow of notes made before. */
  variant: Variant = type === 'sticky' ? 'lime' : 'default',
): string {
  const { text } = DEFAULT_SIZE[type];
  const { w, h } = VARIANT_SIZE[variant] ?? DEFAULT_SIZE[type];
  const box = 'w' in at ? at : { x: at.x - w / 2, y: at.y - h / 2, w, h };
  return createItem(
    doc,
    {
      type,
      x: Math.round(box.x),
      y: Math.round(box.y),
      w: Math.round(box.w),
      h: Math.round(box.h),
      text,
      variant,
    },
    createdBy,
  );
}

/** A frame's title is drawn this far above it. */
const TITLE_HEIGHT = 24;

/** What the board paints, connector lines included. */
function takenBounds(objects: readonly BoardObject[]) {
  const boxes = new Map(objects.filter((o) => o.type !== 'connector').map((o) => [o.id, boxOf(o)]));
  const paths = createPathCache()(objects, (id) => boxes.get(id));
  return objects.flatMap((object) => {
    const box = paintedBounds(object, paths.get(object.id));
    if (!box) return [];
    return [{ left: box.x, top: box.y, right: box.x + box.w, bottom: box.y + box.h }];
  });
}

/**
 * Adds a template as one change, centred on `centre`, or right of everything if that place is
 * taken. Returns the ids of its frames.
 */
export function addTemplate(
  doc: Y.Doc,
  template: Template,
  centre: Point,
  createdBy: string,
): string[] {
  const size = templateSize(template);
  const top = Math.round(centre.y - size.h / 2);
  const left = clearLeft(
    { left: Math.round(centre.x - size.w / 2), top: top - TITLE_HEIGHT },
    { w: size.w, h: size.h + TITLE_HEIGHT },
    takenBounds(listObjects(doc)),
  );
  const meta = { createdBy, origin: LOCAL_ORIGIN };
  const frames: string[] = [];

  doc.transact(() => {
    for (const { title, x, y, w, h, items } of template.frames) {
      const frame = { x: left + x, y: top + y };
      const parentId = createObject(doc, { type: 'frame', ...frame, w, h, text: title }, meta);
      frames.push(parentId);
      for (const item of items) {
        createObject(doc, { ...item, x: frame.x + item.x, y: frame.y + item.y, parentId }, meta);
      }
    }
  }, LOCAL_ORIGIN);

  return frames;
}

export function createStroke(
  doc: Y.Doc,
  stroke: { x: number; y: number; w: number; h: number; points: number[] },
  style: { variant: 'default' | 'thin' | 'thick' | 'marker'; color: string },
  createdBy: string,
): string {
  return createItem(
    doc,
    { type: 'draw', ...stroke, text: '', variant: style.variant, stroke: style.color },
    createdBy,
  );
}

export function createConnector(
  doc: Y.Doc,
  from: ConnectorEnd,
  to: ConnectorEnd,
  point: { x: number; y: number },
  createdBy: string,
): string {
  return createObject(
    doc,
    { type: 'connector', x: point.x, y: point.y, w: 0, h: 0, text: '', from, to },
    { createdBy, origin: LOCAL_ORIGIN },
  );
}

export interface Move {
  id: string;
  x: number;
  y: number;
  /** Set when a drop changes which frame an object sits in. */
  parentId?: string | null;
}

export function moveObjects(doc: Y.Doc, moves: Move[]): void {
  doc.transact(() => {
    for (const move of moves) {
      const patch: UpdateObjectInput = { x: move.x, y: move.y };
      if (move.parentId !== undefined) patch.parentId = move.parentId;
      updateObject(doc, move.id, patch, LOCAL_ORIGIN);
    }
  }, LOCAL_ORIGIN);
}

export function updateFields(doc: Y.Doc, id: string, patch: UpdateObjectInput): void {
  updateObject(doc, id, patch, LOCAL_ORIGIN);
}

/** Fills several shapes as one change. null is the theme's default fill. */
export function setFill(doc: Y.Doc, ids: readonly string[], fill: string | null): void {
  doc.transact(() => {
    for (const id of ids) updateObject(doc, id, { fill }, LOCAL_ORIGIN);
  }, LOCAL_ORIGIN);
}

/** Stores new positions and sizes. A frame that was resized takes in what it now covers. */
export function resizeObjects(
  doc: Y.Doc,
  patches: readonly { id: string; patch: UpdateObjectInput }[],
): void {
  doc.transact(() => {
    for (const { id, patch } of patches) updateObject(doc, id, patch, LOCAL_ORIGIN);
    adoptLooseItems(
      doc,
      patches.map(({ id }) => id),
    );
  }, LOCAL_ORIGIN);
}

/** Sticks each object to a frame, or with null takes it out. */
export function setParents(
  doc: Y.Doc,
  changes: readonly { id: string; parentId: string | null }[],
): void {
  doc.transact(() => {
    for (const { id, parentId } of changes) updateObject(doc, id, { parentId }, LOCAL_ORIGIN);
  }, LOCAL_ORIGIN);
}

export function arrangeObjects(
  doc: Y.Doc,
  ids: readonly string[],
  direction: ReorderDirection,
): void {
  reorderObjects(doc, ids, direction, LOCAL_ORIGIN);
}

/**
 * Deletes the objects, and with them the connectors that point at them. Children of a deleted
 * frame are kept and moved out to the top level.
 */
export function removeObjects(doc: Y.Doc, ids: readonly string[]): void {
  doc.transact(() => {
    const gone = new Set(ids);
    for (const object of listObjects(doc)) {
      if (gone.has(object.id)) continue;
      if (object.parentId && gone.has(object.parentId)) {
        updateObject(doc, object.id, { parentId: null }, LOCAL_ORIGIN);
      }
      if (
        object.type === 'connector' &&
        (gone.has(object.from?.objectId ?? '') || gone.has(object.to?.objectId ?? ''))
      ) {
        gone.add(object.id);
      }
    }
    for (const id of gone) deleteObject(doc, id, LOCAL_ORIGIN);
  }, LOCAL_ORIGIN);
}

/** Copies the snapshots, offset from the originals. Connectors are kept only if both ends are copied. */
export function duplicateObjects(
  doc: Y.Doc,
  snapshots: readonly BoardObject[],
  createdBy: string,
  offset: { x: number; y: number },
): string[] {
  // Back to front, so the copies stack as the originals do.
  const ordered = [...snapshots].sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : 0));
  // Ids are chosen up front: a child or a connector may come before what it refers to.
  const idMap = new Map(
    ordered.filter((o) => o.type !== 'connector').map((o) => [o.id, crypto.randomUUID()]),
  );
  const created: string[] = [];
  const meta = { createdBy, origin: LOCAL_ORIGIN };

  doc.transact(() => {
    // A copy whose frame is not copied stays in that frame, if it is still there.
    const parentOf = (parentId: string | null) => {
      if (!parentId) return null;
      const stays = getObjectsMap(doc).get(parentId)?.get('type') === 'frame';
      return idMap.get(parentId) ?? (stays ? parentId : null);
    };
    for (const object of ordered) {
      if (object.type === 'connector') {
        const from = object.from && idMap.get(object.from.objectId);
        const to = object.to && idMap.get(object.to.objectId);
        if (!from || !to) continue;
        created.push(
          createObject(
            doc,
            {
              type: 'connector',
              x: object.x,
              y: object.y,
              w: 0,
              h: 0,
              text: object.text,
              variant: object.variant,
              from: { objectId: from, anchor: object.from!.anchor },
              to: { objectId: to, anchor: object.to!.anchor },
            },
            meta,
          ),
        );
        continue;
      }
      created.push(
        createObject(
          doc,
          {
            type: object.type,
            x: object.x + offset.x,
            y: object.y + offset.y,
            w: object.w,
            h: object.h,
            text: object.text,
            variant: object.variant,
            rotation: object.rotation,
            fill: object.fill,
            stroke: object.stroke,
            points: object.points,
            parentId: parentOf(object.parentId),
          },
          { ...meta, id: idMap.get(object.id)! },
        ),
      );
    }
  }, LOCAL_ORIGIN);

  return created;
}

/** Puts a saved version back as the user's own edit, so it can be undone. False if nothing differed. */
export function restoreBoard(doc: Y.Doc, objects: readonly BoardObject[]): boolean {
  return restoreObjects(doc, objects, LOCAL_ORIGIN);
}

/** Takes back an AI edit as the user's own change, so that Ctrl+Z brings it back. */
export function undoAi(doc: Y.Doc, jobId: string): boolean {
  return undoAiEdit(doc, jobId, LOCAL_ORIGIN);
}
