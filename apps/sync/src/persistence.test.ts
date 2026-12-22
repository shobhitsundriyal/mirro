import { Document } from '@hocuspocus/server';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import {
  AUTO_VERSION_INTERVAL_MS as INTERVAL,
  Persistence,
  type BoardStore,
  type NewVersion,
} from './persistence.js';

/** An in-memory store whose appends finish only when the test releases them. */
function fakeStore() {
  const rows: Uint8Array[] = [];
  const pending: ((outcome?: Error | boolean) => void)[] = [];
  const versions: NewVersion[] = [];
  const saves: ((error?: Error) => void)[] = [];
  const last = { versionAt: new Date() };
  const store: BoardStore & { compactions: number } = {
    compactions: 0,
    lastVersionAt: async () => last.versionAt,
    saveVersion: (_boardId, version) =>
      new Promise((resolve, reject) => {
        versions.push(version);
        saves.push((error) =>
          error ? reject(error) : resolve({ id: 'version', createdAt: new Date() }),
        );
      }),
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
  return { store, rows, pending, release, versions, saves, last };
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

describe('automatic versions', () => {
  afterEach(() => void vi.useRealTimers());

  const stateOf = (keys: string[]) => {
    const doc = new Y.Doc();
    for (const key of keys) doc.getMap('m').set(key, true);
    return Y.encodeStateAsUpdate(doc);
  };

  const keysOf = (version: NewVersion) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, version.state);
    return Object.keys(doc.getMap('m').toJSON()).sort();
  };

  /** A loaded board whose last version is as old as the clock is advanced. */
  async function loaded(stored = ['old']) {
    vi.useFakeTimers({ toFake: ['Date'] });
    const context = setup();
    if (stored.length > 0) context.rows.push(stateOf(stored));
    await context.persistence.load(context.document);
    let edits = 0;
    const write = async (outcome?: Error) => {
      context.set(`edit${edits++}`);
      const flushed = context.persistence.flush(context.document);
      const settled = outcome ? expect(flushed).rejects.toThrow() : flushed;
      await context.release(outcome);
      await settled;
    };
    const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
    return { ...context, write, advance };
  }

  it('saves what was stored before the write, once an interval has passed', async () => {
    const { write, advance, versions, saves } = await loaded();
    advance(INTERVAL - 1);
    await write();
    expect(versions).toHaveLength(0);

    advance(1);
    await write();
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ label: null, createdBy: null });
    expect(keysOf(versions[0]!)).toEqual(['edit0', 'old']);

    saves[0]!();
    await write();
    expect(versions).toHaveLength(1);
  });

  it('waits for something to be stored, without using up the attempt', async () => {
    const { write, advance, versions } = await loaded([]);
    advance(INTERVAL);
    await write();
    expect(versions).toHaveLength(0);

    await write();
    expect(versions.map(keysOf)).toEqual([['edit0']]);
  });

  it('does not use up the attempt when the write fails', async () => {
    const { write, advance, versions } = await loaded();
    advance(INTERVAL);
    await write(new Error('down'));
    expect(versions).toHaveLength(0);

    await write();
    expect(versions.map(keysOf)).toEqual([['old']]);
  });

  it('takes the age of the last version from the store', async () => {
    const { persistence, document, set, release, rows, versions, last } = setup();
    rows.push(stateOf(['old']));
    last.versionAt = new Date(Date.now() - INTERVAL);
    await persistence.load(document);
    set('a');
    const flushed = persistence.flush(document);
    await release();
    await flushed;
    expect(versions).toHaveLength(1);
  });

  it('neither delays a flush nor overlaps, and idle() waits for it', async () => {
    const { persistence, write, advance, versions, saves } = await loaded();
    advance(INTERVAL);
    await write();
    advance(INTERVAL);
    await write();
    expect(versions).toHaveLength(1);

    let idle = false;
    const waiting = persistence.idle().then(() => (idle = true));
    await tick();
    expect(idle).toBe(false);
    saves[0]!();
    await waiting;
  });

  it('retries a failed save later, not on the very next write', async () => {
    const { persistence, write, advance, versions, saves } = await loaded();
    advance(INTERVAL);
    await write();
    saves[0]!(new Error('down'));
    await persistence.idle();

    await write();
    expect(versions).toHaveLength(1);
    advance(INTERVAL / 10);
    await write();
    expect(versions).toHaveLength(2);
  });

  it('stores the write when the read fails, and retries the version later', async () => {
    const { store, write, advance, versions, rows } = await loaded();
    const load = vi.spyOn(store, 'load').mockRejectedValueOnce(new Error('down'));
    advance(INTERVAL);
    await write();
    expect(rows).toHaveLength(2);

    await write();
    expect(load).toHaveBeenCalledTimes(1);
    advance(INTERVAL / 10);
    await write();
    expect(versions).toHaveLength(1);
  });

  it('counts a named version as the last one', async () => {
    const { persistence, document, write, advance, versions, saves } = await loaded();
    advance(INTERVAL);
    const named = persistence.saveVersion(document, { label: 'v1', createdBy: null });
    saves[0]!();
    await named;
    await write();
    expect(versions.map((version) => version.label)).toEqual(['v1']);
  });
});

function foreignKeyError() {
  return new Error('query failed', { cause: Object.assign(new Error('fk'), { code: '23503' }) });
}
