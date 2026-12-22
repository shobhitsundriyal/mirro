import { InvalidObjectError, listObjects, type BoardOp } from '@mirro/shared';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { applyOps } from './apply.js';

const create = (id: string): BoardOp => ({
  op: 'create',
  id,
  createdBy: 'u1',
  object: { type: 'sticky', x: 0, y: 0, w: 10, h: 10, text: id },
});

function countUpdates(doc: Y.Doc) {
  const origins: unknown[] = [];
  doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin));
  return origins;
}

describe('applyOps', () => {
  it('applies a batch in one transaction with the given origin', () => {
    const doc = new Y.Doc();
    const origins = countUpdates(doc);
    const results = applyOps(
      doc,
      [create('a'), create('b'), { op: 'update', id: 'a', patch: { x: 5 } }],
      'me',
    );

    expect(results).toEqual(['a', 'b', 'a'].map((id) => ({ id, applied: true })));
    expect(origins).toEqual(['me']);
    expect(listObjects(doc).map((o) => [o.id, o.x])).toEqual([
      ['a', 5],
      ['b', 0],
    ]);
  });

  it('applies nothing when a later op is invalid', () => {
    const doc = new Y.Doc();
    applyOps(doc, [create('a')], 'me');
    const origins = countUpdates(doc);
    const ops: BoardOp[] = [create('b'), { op: 'update', id: 'a', patch: { variant: 'actor' } }];

    expect(() => applyOps(doc, ops, 'me')).toThrow(InvalidObjectError);
    expect(() => applyOps(doc, ops, 'me')).toThrow(/ops\.1\.variant/);
    expect(origins).toEqual([]);
    expect(listObjects(doc).map((o) => o.id)).toEqual(['a']);
  });

  it('changes nothing for a single invalid op', () => {
    const doc = new Y.Doc();
    applyOps(doc, [create('a')], 'me');
    const origins = countUpdates(doc);

    expect(() => applyOps(doc, [create('a')], 'me')).toThrow(InvalidObjectError);
    expect(origins).toEqual([]);
  });

  it('reports a missing target without failing the batch', () => {
    const doc = new Y.Doc();
    const results = applyOps(
      doc,
      [{ op: 'update', id: 'gone', patch: { x: 1 } }, { op: 'delete', id: 'gone' }, create('a')],
      'me',
    );
    expect(results.map((r) => r.applied)).toEqual([false, false, true]);
  });

  it('generates an id for a create without one', () => {
    const doc = new Y.Doc();
    const op: BoardOp = { ...(create('a') as Extract<BoardOp, { op: 'create' }>), id: undefined };
    const results = applyOps(doc, [op, create('b')], 'me');
    expect(listObjects(doc).map((o) => o.id)).toContain(results[0]!.id);
  });
});
