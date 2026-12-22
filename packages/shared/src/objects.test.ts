import { describe, expect, it } from 'vitest';

import {
  createObjectInputSchema,
  OBJECT_TYPES,
  updateObjectInputSchema,
  variantSchema,
} from './objects';

const base = { type: 'rect', x: 0, y: 0, w: 10, h: 10, text: '' };
const accepts = (value: unknown) => createObjectInputSchema.safeParse(value).success;

describe('createObjectInputSchema', () => {
  it.each(OBJECT_TYPES)('accepts a plain %s', (type) => {
    expect(accepts({ ...base, type })).toBe(true);
    expect(accepts({ ...base, type, variant: 'default' })).toBe(true);
  });

  it('accepts a matching variant and rejects a mismatched one', () => {
    expect(accepts({ ...base, variant: 'diamond' })).toBe(true);
    expect(accepts({ ...base, type: 'sticky', variant: 'diamond' })).toBe(false);
    expect(variantSchema.safeParse('nope').success).toBe(false);
  });

  it.each([
    { w: -1 },
    { h: -1 },
    { x: Number.NaN },
    { y: Number.POSITIVE_INFINITY },
    { x: '1' },
    { type: 'star' },
    { text: undefined },
    { from: { objectId: 'a', anchor: 'top' } },
  ])('rejects %o', (override) => {
    expect(accepts({ ...base, ...override })).toBe(false);
  });
});

describe('updateObjectInputSchema', () => {
  it('injects no defaults', () => {
    const result = updateObjectInputSchema.safeParse({ x: 5 });
    expect(result.success && result.data).toEqual({ x: 5 });
    const empty = updateObjectInputSchema.safeParse({});
    expect(empty.success && empty.data).toEqual({});
  });

  it.each(['type', 'id', 'createdBy', 'createdAt'])('rejects a change to %s', (key) => {
    expect(updateObjectInputSchema.safeParse({ [key]: 'rect' }).success).toBe(false);
  });
});
