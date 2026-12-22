// Pure application of board operations to a Y.Doc: no server, no database.
import {
  createObject,
  deleteObject,
  InvalidObjectError,
  updateObject,
  type ApplyResponse,
  type BoardOp,
} from '@mirro/shared';
import * as Y from 'yjs';

type Results = ApplyResponse['results'];
type IdentifiedOp = BoardOp & { id: string };

function applyOne(doc: Y.Doc, op: IdentifiedOp, origin: unknown): Results[number] {
  switch (op.op) {
    case 'create':
      createObject(doc, op.object, { id: op.id, createdBy: op.createdBy, origin });
      return { id: op.id, applied: true };
    case 'update':
      return { id: op.id, applied: updateObject(doc, op.id, op.patch, origin) };
    case 'delete':
      return { id: op.id, applied: deleteObject(doc, op.id, origin) };
  }
}

function applyAll(doc: Y.Doc, ops: IdentifiedOp[], origin: unknown): Results {
  let results: Results = [];
  doc.transact(() => {
    results = ops.map((op, index) => {
      try {
        return applyOne(doc, op, origin);
      } catch (error) {
        if (!(error instanceof InvalidObjectError) || ops.length === 1) throw error;
        throw new InvalidObjectError(
          error.issues.map((issue) => ({ ...issue, path: ['ops', index, ...issue.path] })),
        );
      }
    });
  }, origin);
  return results;
}

/**
 * Applies all ops in one transaction, or none. Throws InvalidObjectError. A missing
 * update or delete target is reported as `applied: false`.
 */
export function applyOps(doc: Y.Doc, ops: BoardOp[], origin: unknown): Results {
  const identified = ops.map((op): IdentifiedOp =>
    op.op === 'create' ? { ...op, id: op.id ?? crypto.randomUUID() } : { ...op },
  );

  // Yjs cannot roll back, so a batch is tried on a copy first. A single op needs no
  // copy: the board helpers validate before they change anything.
  if (identified.length > 1) {
    const scratch = new Y.Doc();
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
    try {
      applyAll(scratch, identified, origin);
    } finally {
      scratch.destroy();
    }
  }

  return applyAll(doc, identified, origin);
}
