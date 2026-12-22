import { describe, expect, it } from 'vitest';

import { applyRequestSchema, boardOpSchema, statelessMessageSchema } from './internal';

const createOp = {
  op: 'create',
  object: { type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'hi' },
  createdBy: 'user-1',
};

describe('boardOpSchema', () => {
  it('accepts create, update and delete', () => {
    expect(boardOpSchema.safeParse(createOp).success).toBe(true);
    expect(boardOpSchema.safeParse({ op: 'update', id: 'a', patch: { x: 5 } }).success).toBe(true);
    expect(boardOpSchema.safeParse({ op: 'delete', id: 'a' }).success).toBe(true);
  });

  it('rejects an unknown op and an empty id', () => {
    expect(boardOpSchema.safeParse({ op: 'move', id: 'a' }).success).toBe(false);
    expect(boardOpSchema.safeParse({ op: 'delete', id: '' }).success).toBe(false);
  });

  it('limits a client-supplied create id to 128 characters', () => {
    expect(boardOpSchema.safeParse({ ...createOp, id: 'a'.repeat(128) }).success).toBe(true);
    expect(boardOpSchema.safeParse({ ...createOp, id: 'a'.repeat(129) }).success).toBe(false);
  });

  it('rejects a patch that tries to change the type', () => {
    expect(
      boardOpSchema.safeParse({ op: 'update', id: 'a', patch: { type: 'rect' } }).success,
    ).toBe(false);
  });
});

describe('applyRequestSchema', () => {
  it('requires between 1 and 5000 ops and a bounded origin', () => {
    const base = { origin: 'session-1' };
    expect(applyRequestSchema.safeParse({ ...base, ops: [] }).success).toBe(false);
    expect(applyRequestSchema.safeParse({ ...base, ops: [createOp] }).success).toBe(true);
    const tooMany = Array.from({ length: 5001 }, () => createOp);
    expect(applyRequestSchema.safeParse({ ...base, ops: tooMany }).success).toBe(false);
    expect(applyRequestSchema.safeParse({ ops: [createOp], origin: '' }).success).toBe(false);
    expect(applyRequestSchema.safeParse({ ops: [createOp], origin: 'o'.repeat(201) }).success).toBe(
      false,
    );
  });
});

describe('statelessMessageSchema', () => {
  it('accepts a role message and rejects owner-less garbage', () => {
    expect(statelessMessageSchema.safeParse({ type: 'role', role: 'editor' }).success).toBe(true);
    expect(statelessMessageSchema.safeParse({ type: 'role', role: 'root' }).success).toBe(false);
    expect(statelessMessageSchema.safeParse({ type: 'comments' }).success).toBe(true);
    expect(statelessMessageSchema.safeParse({ type: 'notification' }).success).toBe(true);
    expect(statelessMessageSchema.safeParse({ type: 'ping' }).success).toBe(false);
  });
});
