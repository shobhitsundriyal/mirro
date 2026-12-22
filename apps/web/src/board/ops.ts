// Every edit the user makes goes through here, under one origin, so Y.UndoManager can
// undo the user's own changes and nobody else's.
import {
  createObject,
  deleteObject,
  listObjects,
  updateObject,
  type BoardObject,
  type CreateObjectInput,
  type ConnectorEnd,
  type ObjectType,
  type UpdateObjectInput,
} from '@mirro/shared';
import type * as Y from 'yjs';

export const LOCAL_ORIGIN = 'local-edit';

export const DEFAULT_SIZE: Record<
  Exclude<ObjectType, 'connector'>,
  { w: number; h: number; text: string }
> = {
  sticky: { w: 200, h: 160, text: '' },
  rect: { w: 160, h: 100, text: '' },
  ellipse: { w: 140, h: 100, text: '' },
  text: { w: 200, h: 40, text: 'Text' },
  frame: { w: 420, h: 300, text: 'Frame' },
};

export function createShape(
  doc: Y.Doc,
  type: Exclude<ObjectType, 'connector'>,
  centre: { x: number; y: number },
  createdBy: string,
): string {
  const size = DEFAULT_SIZE[type];
  const input: CreateObjectInput = {
    type,
    x: Math.round(centre.x - size.w / 2),
    y: Math.round(centre.y - size.h / 2),
    w: size.w,
    h: size.h,
    text: size.text,
  };
  return createObject(doc, input, { createdBy, origin: LOCAL_ORIGIN });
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
  const ordered = [...snapshots].sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : 0));
  const idMap = new Map<string, string>();
  const created: string[] = [];

  doc.transact(() => {
    for (const object of ordered) {
      if (object.type === 'connector') continue;
      const id = createObject(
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
          // A copied child stays in its frame only when the frame is copied too.
          parentId:
            object.parentId && idMap.has(object.parentId) ? idMap.get(object.parentId) : null,
        },
        { createdBy, origin: LOCAL_ORIGIN },
      );
      idMap.set(object.id, id);
      created.push(id);
    }
    for (const object of ordered) {
      if (object.type !== 'connector' || !object.from || !object.to) continue;
      const from = idMap.get(object.from.objectId);
      const to = idMap.get(object.to.objectId);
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
            from: { objectId: from, anchor: object.from.anchor },
            to: { objectId: to, anchor: object.to.anchor },
          },
          { createdBy, origin: LOCAL_ORIGIN },
        ),
      );
    }
  }, LOCAL_ORIGIN);

  return created;
}
