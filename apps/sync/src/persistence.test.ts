import { Document } from '@hocuspocus/server';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { Persistence, type BoardStore } from './persistence.js';

/** An in-memory store whose appends finish only when the test releases them. */
function fakeStore() {
  const rows: Uint8Array[] = [];
  const pending: ((outcome?: Error | boolean) => void)[] = [];
  const store: BoardStore & { compactions: number } = {
    compactions: 0,
    exists: async () => true,
    load: async () => ({ snapshot: null, updates: [...rows] }),
    append: (_boardId, update) =>
      new Promise((resolve, reject) => {
        pending.push((outcome = true) => {
          if (outcome instanceof Error) return reject(outcome);
          if (outcome) rows.push(update);
          resolve(outcome);
        });
      }),
    compact: async () => void store.compactions++,
  };
  const release = async (outcome?: Error | boolean) => {
    await tick();
    pending.shift()!(outcome);
    await tick();
  };
  return { store, rows, pending, release };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const fake = fakeStore();
  const persistence = new Persistence(fake.store, pino({ level: 'silent' }));
  const document = new Document('board');
  persistence.attach(document);
  const set = (key: string) => document.getMap('m').set(key, true);
  const stored = () => {
    const doc = new Y.Doc();
    for (const row of fake.rows) Y.applyUpdate(doc, row);
    return Object.keys(doc.getMap('m').toJSON()).sort();
  };
  return { ...fake, persistence, document, set, stored };
}

describe('Persistence.flush', () => {
  it('shares one insert between callers waiting behind a running one', async () => {
    const { persistence, document, set, stored, pending, release, rows } = setup();
    set('a');
    const first = persistence.flush(document);
    await tick();

    const done: string[] = [];
    set('b');
    const second = persistence.flush(document).then(() => done.push('second'));
    set('c');
    const third = persistence.flush(document).then(() => done.push('third'));

    await release();
    await first;
    expect(done).toEqual([]);
    expect(pending).toHaveLength(1);

    await release();
    await Promise.all([second, third]);
    expect(rows).toHaveLength(2);
    expect(stored()).toEqual(['a', 'b', 'c']);
  });

  it('requeues on failure and keeps later updates', async () => {
    const { persistence, document, set, stored, release } = setup();
    set('a');
    const failed = expect(persistence.flush(document)).rejects.toThrow('Could not store');
    await tick();
    set('b');
    // Its own updates were taken by the failing write, so it must write them again.
    const retry = persistence.flush(document);

    await release(new Error('down'));
    await failed;
    await release();
    await retry;
    expect(stored()).toEqual(['a', 'b']);
  });

  it('rejects a caller whose updates were only in the failed write', async () => {
    const { persistence, document, set, stored, release } = setup();
    set('a');
    const failed = expect(persistence.flush(document)).rejects.toThrow();
    await release(new Error('down'));
    await failed;

    const retry = persistence.flush(document);
    await release();
    await retry;
    expect(stored()).toEqual(['a']);
  });

  it.each([
    ['the store reports no board', false],
    ['of a wrapped foreign key violation', foreignKeyError()],
  ])('drops the buffer when %s', async (_name, outcome) => {
    const { persistence, document, set, release, pending } = setup();
    set('a');
    const flushed = persistence.flush(document);
    await release(outcome);
    await flushed;
    expect(persistence.isDeleted(document)).toBe(true);

    set('b');
    await persistence.flush(document);
    expect(pending).toHaveLength(0);
  });

  it('does not write back what was loaded, and compacts past 200 rows', async () => {
    const { persistence, document, set, rows, store, release, pending } = setup();
    for (let i = 0; i < 200; i++) rows.push(Y.encodeStateAsUpdate(new Y.Doc()));
    await persistence.load(document);
    await persistence.flush(document);
    expect(pending).toHaveLength(0);
    expect(store.compactions).toBe(0);

    set('a');
    const flushed = persistence.flush(document);
    await release();
    await flushed;
    await persistence.idle();
    expect(store.compactions).toBe(1);
  });
});

function foreignKeyError() {
  return new Error('query failed', { cause: Object.assign(new Error('fk'), { code: '23503' }) });
}
