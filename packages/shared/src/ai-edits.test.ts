import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { applyAiEdit, listAiEdits, MAX_AI_EDITS, undoAiEdit } from './ai-edits';
import {
  createObject,
  deleteObject,
  getAiEditsMap,
  getObjectsMap,
  InvalidObjectError,
  listObjects,
  updateObject,
} from './board';
import type { AiEditRequest } from './internal';
import type { CreateObjectInput } from './objects';

const meta = { createdBy: 'user-1', origin: 'test' };
const item = (extra: Partial<CreateObjectInput> = {}): CreateObjectInput => ({
  type: 'sticky',
  x: 0,
  y: 0,
  w: 100,
  h: 100,
  text: '',
  ...extra,
});
const end = (objectId: string) => ({ objectId, anchor: 'center' as const });
const link = (from: string, to: string) =>
  item({ type: 'connector', from: end(from), to: end(to) });

const JOB = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

/** Groups two notes into a new frame, with a title and an arrow. */
const edit = (extra: Partial<AiEditRequest> = {}): AiEditRequest => ({
  jobId: JOB,
  kind: 'cluster',
  requestedBy: { id: 'user-2', name: 'Ann' },
  create: [
    { id: 'frame', object: item({ type: 'frame', text: 'Theme' }) },
    { id: 'title', object: item({ type: 'text', text: 'Title', parentId: 'frame' }) },
    { id: 'arrow', object: link('title', 'a') },
  ],
  move: [
    { id: 'a', x: 500, y: 600, parentId: 'frame' },
    { id: 'b', x: 700, y: 600, parentId: 'frame' },
  ],
  ...extra,
});

function board(): Y.Doc {
  const doc = new Y.Doc();
  createObject(doc, item({ text: 'A', x: 1, y: 2 }), { ...meta, id: 'a' });
  createObject(doc, item({ text: 'B', x: 3, y: 4 }), { ...meta, id: 'b' });
  return doc;
}

function applied(): Y.Doc {
  const doc = board();
  applyAiEdit(doc, edit(), 'ai');
  return doc;
}

const get = (doc: Y.Doc, id: string) => listObjects(doc).find((object) => object.id === id);
const ids = (doc: Y.Doc) =>
  listObjects(doc)
    .map((object) => object.id)
    .sort();

function sync(a: Y.Doc, b: Y.Doc): void {
  const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, fromA);
  Y.applyUpdate(a, fromB);
}

describe('applyAiEdit', () => {
  it('creates, moves and records in one transaction with the given origin', () => {
    const doc = board();
    const origins: unknown[] = [];
    doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin));

    expect(applyAiEdit(doc, edit(), 'ai')).toBe(true);

    expect(origins).toEqual(['ai']);
    expect(ids(doc)).toEqual(['a', 'arrow', 'b', 'frame', 'title']);
    expect(get(doc, 'title')).toMatchObject({ createdBy: 'user-2', parentId: 'frame' });
    expect(get(doc, 'a')).toMatchObject({ x: 500, y: 600, parentId: 'frame' });
    expect(listAiEdits(doc)).toMatchObject([
      {
        jobId: JOB,
        undone: false,
        created: [
          { id: 'frame', text: 'Theme' },
          { id: 'title', text: 'Title' },
          { id: 'arrow', text: '' },
        ],
        moved: [
          {
            id: 'a',
            before: { x: 1, y: 2, parentId: null },
            after: { x: 500, y: 600, parentId: 'frame' },
          },
          { id: 'b' },
        ],
      },
    ]);
  });

  it('refuses the same job again', () => {
    const doc = applied();
    updateObject(doc, 'a', { x: 9 }, 'test');
    expect(applyAiEdit(doc, edit(), 'ai')).toBe(false);
    expect(get(doc, 'a')?.x).toBe(9);
  });

  it('skips a moved object that is gone or unreadable', () => {
    const doc = board();
    deleteObject(doc, 'b', 'test');
    getObjectsMap(doc).get('a')!.set('x', 'left');
    expect(applyAiEdit(doc, edit(), 'ai')).toBe(true);
    expect(listAiEdits(doc)[0]!.moved).toEqual([]);
    expect(getObjectsMap(doc).get('a')!.get('x')).toBe('left');
    expect(getObjectsMap(doc).has('b')).toBe(false);
  });

  it.each<[string, Partial<AiEditRequest>, string]>([
    ['a taken id', { create: [{ id: 'a', object: item() }] }, 'create.0.id'],
    [
      'a repeated id',
      {
        create: [
          { id: 'n', object: item() },
          { id: 'n', object: item() },
        ],
      },
      'create.1.id',
    ],
    ['a bad object', { create: [{ id: 'n', object: item({ w: -1 }) }] }, 'create.0.object.w'],
    [
      'a parent that is not a frame',
      { create: [{ id: 'n', object: item({ parentId: 'a' }) }] },
      'create.0.object.parentId',
    ],
    [
      'a connector to nothing',
      { create: [{ id: 'n', object: link('a', 'nowhere') }] },
      'create.0.object.to.objectId',
    ],
    [
      'a move into a missing frame',
      { move: [{ id: 'a', x: 0, y: 0, parentId: 'nowhere' }] },
      'move.0.parentId',
    ],
    ['a move to nowhere', { move: [{ id: 'a', x: NaN, y: 0, parentId: null }] }, 'move.0.x'],
    [
      'a double move',
      {
        move: [
          { id: 'a', x: 0, y: 0, parentId: null },
          { id: 'a', x: 1, y: 1, parentId: null },
        ],
      },
      'move.1.id',
    ],
  ])('changes nothing for %s', (_name, extra, path) => {
    const doc = board();
    const before = Y.encodeStateAsUpdate(doc);
    const request = edit({ create: [], move: [], ...extra });
    // A valid object first shows that nothing is written before a later one fails.
    request.create = [{ id: 'first', object: item() }, ...request.create];
    const shifted = path.replace(/^create\.(\d)/, (_m, i) => `create.${Number(i) + 1}`);

    expect(() => applyAiEdit(doc, request, 'ai')).toThrow(InvalidObjectError);
    expect(() => applyAiEdit(doc, request, 'ai')).toThrow(shifted);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
  });

  it(`keeps the newest ${MAX_AI_EDITS} records, dropping invalid ones first`, () => {
    const doc = new Y.Doc();
    getAiEditsMap(doc).set('junk', { nonsense: true });
    const jobs = Array.from({ length: MAX_AI_EDITS + 2 }, () => crypto.randomUUID());
    for (const jobId of jobs) applyAiEdit(doc, edit({ jobId, create: [], move: [] }), 'ai');

    expect(getAiEditsMap(doc).size).toBe(MAX_AI_EDITS);
    expect(getAiEditsMap(doc).has('junk')).toBe(false);
    expect(getAiEditsMap(doc).has(jobs.at(-1)!)).toBe(true);
  });
});

describe('undoAiEdit', () => {
  it('puts the board back, once', () => {
    const doc = board();
    const before = listObjects(doc);
    applyAiEdit(doc, edit(), 'ai');

    expect(undoAiEdit(doc, JOB, 'undo')).toBe(true);
    expect(listObjects(doc)).toEqual(before);
    expect(listAiEdits(doc)[0]!.undone).toBe(true);
    expect(undoAiEdit(doc, JOB, 'undo')).toBe(false);
    expect(undoAiEdit(doc, crypto.randomUUID(), 'undo')).toBe(false);
  });

  it('keeps a later move whole, with its frame', () => {
    const doc = applied();
    createObject(doc, item({ type: 'frame' }), { ...meta, id: 'mine' });
    updateObject(doc, 'a', { x: 900 }, 'test');
    updateObject(doc, 'b', { x: 900, parentId: 'mine' }, 'test');

    undoAiEdit(doc, JOB, 'undo');

    // Its frame goes, so it cannot stay in it, but it stays where it was put.
    expect(get(doc, 'a')).toMatchObject({ x: 900, y: 600, parentId: null });
    expect(get(doc, 'b')).toMatchObject({ x: 900, y: 600, parentId: 'mine' });
  });

  it('keeps what people wrote, and what they put in an AI frame', () => {
    const doc = applied();
    updateObject(doc, 'frame', { text: 'Our theme' }, 'test');
    updateObject(doc, 'title', { text: 'Our title' }, 'test');
    updateObject(doc, 'arrow', { text: 'because' }, 'test');
    createObject(doc, item({ parentId: 'frame' }), { ...meta, id: 'own' });

    undoAiEdit(doc, JOB, 'undo');

    expect(ids(doc)).toEqual(['a', 'arrow', 'b', 'frame', 'own', 'title']);
    expect(get(doc, 'own')?.parentId).toBe('frame');
    // The frame survives, but a moved note still goes home.
    expect(get(doc, 'a')).toMatchObject({ x: 1, y: 2, parentId: null });
  });

  it('frees items in a removed frame and drops connectors to removed objects', () => {
    const doc = applied();
    createObject(doc, item({ parentId: 'frame' }), { ...meta, id: 'own' });
    createObject(doc, link('title', 'own'), { ...meta, id: 'mine' });
    updateObject(doc, 'arrow', { text: 'labelled' }, 'test');

    undoAiEdit(doc, JOB, 'undo');

    // The labelled arrow loses its end with the title, so it goes too.
    expect(ids(doc)).toEqual(['a', 'b', 'own']);
    expect(get(doc, 'own')?.parentId).toBeNull();
  });

  it('does not restore a parent frame that is gone', () => {
    const doc = board();
    createObject(doc, item({ type: 'frame' }), { ...meta, id: 'old' });
    updateObject(doc, 'a', { parentId: 'old' }, 'test');
    applyAiEdit(doc, edit(), 'ai');
    deleteObject(doc, 'old', 'test');

    undoAiEdit(doc, JOB, 'undo');

    expect(get(doc, 'a')).toMatchObject({ x: 1, y: 2, parentId: null });
  });

  it('converges when two people undo at once', () => {
    const a = board();
    const before = listObjects(a);
    applyAiEdit(a, edit(), 'ai');
    const b = new Y.Doc();
    sync(a, b);

    expect(undoAiEdit(a, JOB, 'undo')).toBe(true);
    expect(undoAiEdit(b, JOB, 'undo')).toBe(true);
    sync(a, b);

    expect(listObjects(a)).toEqual(listObjects(b));
    expect(listObjects(a)).toEqual(before);
    expect(listAiEdits(b)[0]!.undone).toBe(true);
  });

  it('can itself be undone', () => {
    const server = applied();
    const doc = new Y.Doc();
    sync(server, doc);
    const after = listObjects(doc);
    const manager = new Y.UndoManager([getObjectsMap(doc), getAiEditsMap(doc)], {
      trackedOrigins: new Set(['undo']),
    });

    undoAiEdit(doc, JOB, 'undo');
    manager.undo();

    expect(listObjects(doc)).toEqual(after);
    expect(listAiEdits(doc)[0]!.undone).toBe(false);
  });
});
