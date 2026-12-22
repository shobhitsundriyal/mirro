import { describe, expect, it } from 'vitest';

import { boardUpdates } from './schema';

describe('bytea column', () => {
  const column = boardUpdates.update;

  it('sends only the bytes of the view it was given', () => {
    const view = new Uint8Array([9, 1, 2, 9]).subarray(1, 3);
    expect(column.mapToDriverValue(view)).toEqual(Buffer.from([1, 2]));
  });

  it('returns a plain Uint8Array for a Buffer', () => {
    const value = column.mapFromDriverValue(Buffer.from([1, 2]));
    expect(value).toEqual(new Uint8Array([1, 2]));
    expect(Buffer.isBuffer(value)).toBe(false);
  });
});
