import { getBoardAccess, type Db } from '@mirro/db';
import { signToken } from '@mirro/shared/token';
import type { SyncClient } from '@mirro/shared/sync-client';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiQueue } from './ai-queue.js';
import { buildApp, type AppDeps } from './app.js';

vi.mock('@mirro/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mirro/db')>()),
  getBoardAccess: vi.fn(),
}));

const SECRET = 'test-secret-test-secret-test-secret';
const BOARD = '6f1c1b6e-2f0a-4c57-9d55-0a6d3b0c9a11';
const USER = '0b9d2f64-9b59-4a86-9a2d-2f7f6f0f4a22';
const JOB = '2a0f5a9e-7c1f-4c0f-8a2d-9d8f6b1c2d33';

const apps: ReturnType<typeof buildApp>[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

/** A transaction that finds the user, then answers the two counts in turn. */
function fakeDb(today: number, running: number) {
  const counts = [today, running];
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ for: async () => [{ name: 'Sam' }] }) }) }),
    $count: async () => counts.shift(),
    insert: () => ({
      values: (values: object) => ({
        returning: async () => [
          {
            id: JOB,
            status: 'queued',
            progress: 0,
            error: null,
            createdAt: new Date(),
            ...values,
          },
        ],
      }),
    }),
  };
  const set = vi.fn(() => ({ where: async () => {} }));
  const db = {
    transaction: (work: (t: typeof tx) => unknown) => work(tx),
    update: () => ({ set }),
  } as unknown as Db;
  return { db, set };
}

async function post(objectIds: string[], overrides: Partial<AppDeps> = {}) {
  vi.mocked(getBoardAccess).mockResolvedValue({ exists: true, role: 'editor' });
  const add = vi.fn(async () => {});
  const app = buildApp({
    checks: { db: async () => undefined, redis: async () => undefined },
    corsOrigin: 'http://localhost:5173',
    db: fakeDb(0, 0).db,
    jwtSecret: SECRET,
    sync: { aiJobChanged: async () => {} } as unknown as SyncClient,
    aiQueue: { add },
    evalHooks: false,
    ...overrides,
  });
  apps.push(app);
  const res = await app.inject({
    method: 'POST',
    url: `/api/boards/${BOARD}/ai/cluster`,
    headers: { authorization: `Bearer ${await signToken(USER, SECRET)}` },
    payload: { objectIds },
  });
  return { res, add };
}

const ids = (count: number) => Array.from({ length: count }, (_, i) => `note-${i}`);

describe('POST /boards/:id/ai/cluster', () => {
  it('queues a job', async () => {
    const { res, add } = await post(ids(2));
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ id: JOB, kind: 'cluster', status: 'queued' });
    expect(add).toHaveBeenCalledWith(JOB);
  });

  it.each([
    [['a', 'a'], 'Select at least 2 notes to group'],
    [ids(101), 'The AI works with up to 100 notes at a time. Select fewer notes.'],
  ])('400 for a selection of the wrong size', async (objectIds, message) => {
    const { res, add } = await post(objectIds);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe(message);
    expect(add).not.toHaveBeenCalled();
  });

  it.each([
    [10, 0, 429, 'You have used your 10 AI requests for today. Try again tomorrow.'],
    [9, 1, 409, 'Your last AI request is still running.'],
  ])('after %i today and %i running: %i', async (today, running, status, message) => {
    const { res, add } = await post(ids(2), { db: fakeDb(today, running).db });
    expect(res.statusCode).toBe(status);
    expect(res.json().error.message).toBe(message);
    expect(add).not.toHaveBeenCalled();
  });

  it('503 and a failed job when the queue is down', async () => {
    const { db, set } = fakeDb(0, 0);
    const add = vi.fn().mockRejectedValue(new Error('no redis'));
    const { res } = await post(ids(2), { db, aiQueue: { add } });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('ai_unavailable');
    expect(set).toHaveBeenCalledWith({
      status: 'failed',
      error: 'The AI is unavailable right now. Try again soon.',
    });
  });
});

describe('AI queue', () => {
  it('fails instead of hanging when Redis cannot be reached', { timeout: 10_000 }, async () => {
    const redis = new Redis('redis://127.0.0.1:1');
    redis.on('error', () => {});
    const queue = createAiQueue(redis, () => {});
    await expect(queue.add(JOB)).rejects.toThrow();
    await queue.close();
    redis.disconnect();
  });
});

describe('the other kinds', () => {
  const send = async (kind: string, payload: object) => {
    vi.mocked(getBoardAccess).mockResolvedValue({ exists: true, role: 'editor' });
    const add = vi.fn(async () => {});
    const app = buildApp({
      checks: { db: async () => undefined, redis: async () => undefined },
      corsOrigin: 'http://localhost:5173',
      db: fakeDb(0, 0).db,
      jwtSecret: SECRET,
      sync: { aiJobChanged: async () => {} } as unknown as SyncClient,
      aiQueue: { add },
      evalHooks: false,
    });
    apps.push(app);
    const res = await app.inject({
      method: 'POST',
      url: `/api/boards/${BOARD}/ai/${kind}`,
      headers: { authorization: `Bearer ${await signToken(USER, SECRET)}` },
      payload,
    });
    return { res, add };
  };

  it.each([
    ['summary', { objectIds: ['one'] }],
    ['critique', { objectIds: ['one'] }],
    ['diagram', { text: 'A logs in', at: { x: 1, y: 2 } }],
    ['ideas', { text: 'a'.repeat(4000), at: { x: 1, y: 2 } }],
  ])('queues a %s', async (kind, payload) => {
    const { res, add } = await send(kind, payload);
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ kind, status: 'queued' });
    expect(add).toHaveBeenCalledWith(JOB);
  });

  it.each([
    ['summary', { objectIds: ids(101) }],
    ['summary', { objectIds: [] }],
    ['critique', { objectIds: [] }],
    ['diagram', { text: '  ', at: { x: 0, y: 0 } }],
    ['diagram', { text: 'a'.repeat(2001), at: { x: 0, y: 0 } }],
    ['diagram', { text: 'A logs in' }],
    ['ideas', { text: '  ', at: { x: 0, y: 0 } }],
    ['ideas', { text: 'a'.repeat(4001), at: { x: 0, y: 0 } }],
    ['ideas', { text: 'Dark mode' }],
    ['ideas', { text: 'Dark mode', at: { x: 0, y: 0 }, extra: true }],
  ])('400 for a bad %s request', async (kind, payload) => {
    const { res, add } = await send(kind, payload);
    expect(res.statusCode).toBe(400);
    expect(add).not.toHaveBeenCalled();
  });

  it.each([
    ['summary', 'notes'],
    ['critique', 'items'],
  ])('says what there is too much of for a %s', async (kind, noun) => {
    const { res, add } = await send(kind, { objectIds: ids(101) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toBe(
      `The AI works with up to 100 ${noun} at a time. Select fewer ${noun}.`,
    );
    expect(add).not.toHaveBeenCalled();
  });
});
