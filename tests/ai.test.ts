// The AI pipeline with the real API, sync and Postgres, and a fake model.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { aiJobs } from '@mirro/db';
import {
  aiJobSchema,
  aiJobsResponseSchema,
  listObjects,
  MAX_AI_JOBS_PER_DAY,
  undoAiEdit,
  type AiJob,
  type BoardObject,
} from '@mirro/shared';
import type { LLMRequest } from '@mirro/worker/llm';
import { LLMError } from '@mirro/worker/llm';
import { createAiWorker } from '@mirro/worker/worker';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { startStack, type Stack, type TestUser } from './helpers/stack';
import { waitFor } from './helpers/wait';
import { sticky } from './helpers/ws';

const requestSchema = z.object({ notes: z.array(z.object({ id: z.string(), text: z.string() })) });

/** Groups notes by the first word of their text. */
function goodAnswer(request: LLMRequest) {
  const result = requestSchema.safeParse(JSON.parse(request.user));
  if (!result.success) throw result.error;
  const numbers = new Map<string, number>();
  const notes: Record<string, number> = {};
  for (const { id, text } of result.data.notes) {
    const title = text.split(' ')[0]!;
    if (!numbers.has(title)) numbers.set(title, numbers.size + 1);
    notes[id] = numbers.get(title)!;
  }
  return { themes: [...numbers].map(([title, number]) => ({ number, title })), notes };
}

let respond: (request: LLMRequest) => Promise<unknown>;
const provider = { generate: (request: LLMRequest) => respond(request) };

let stack: Stack;
beforeAll(async () => {
  stack = await startStack({ ai: { provider } });
});
afterAll(async () => {
  await stack?.stop();
});
beforeEach(() => {
  respond = async (request) => goodAnswer(request);
});

async function boardWithNotes() {
  const team = await stack.createTeam();
  const ids: string[] = [];
  for (const [i, text] of ['cats purr', 'dogs bark', 'cats nap', 'dogs dig'].entries()) {
    const body = sticky(text, { x: i * 150, y: 0 });
    ids.push(await stack.postObject(team.boardId, team.editor.token, body));
  }
  return { ...team, ids };
}

const cluster = (boardId: string, token: string | undefined, objectIds: string[]) =>
  stack.request('POST', `/boards/${boardId}/ai/cluster`, { token, body: { objectIds } });

async function jobRow(id: string) {
  const [row] = await stack.db.select().from(aiJobs).where(eq(aiJobs.id, id));
  return row!;
}

/** Starts a job that must be accepted, and waits for it to end. */
async function finishedJob(boardId: string, user: TestUser, ids: string[]) {
  const response = await cluster(boardId, user.token, ids);
  expect(response.status).toBe(202);
  const job = aiJobSchema.safeParse(response.body);
  if (!job.success) throw job.error;
  await stack.aiIdle();
  return jobRow(job.data.id);
}

describe('grouping notes', () => {
  it('groups them live for everyone and records the job', async () => {
    const { boardId, editor, viewer, ids } = await boardWithNotes();
    const watcher = await stack.connect(boardId, viewer.token);

    const row = await finishedJob(boardId, editor, ids);
    expect(row).toMatchObject({
      status: 'succeeded',
      progress: 100,
      error: null,
      result: { groups: 2, notes: 4 },
    });

    const framesNow = () => watcher.objects().filter((object) => object.type === 'frame');
    await waitFor(() => framesNow().length === 2, 'the frames');
    const frames = framesNow();
    expect(frames.map((frame) => frame.text).sort()).toEqual(['cats', 'dogs']);
    for (const frame of frames) {
      const inside = watcher.objects().filter((object) => object.parentId === frame.id);
      expect(inside.map((note) => note.text.split(' ')[0])).toEqual([frame.text, frame.text]);
    }
    watcher.destroy();

    const list = await stack.ok(aiJobsResponseSchema, 'GET', `/boards/${boardId}/ai/jobs`, {
      token: editor.token,
    });
    expect(list.usedToday).toBe(1);
    expect(list.jobs).toMatchObject([
      { id: row.id, status: 'succeeded', requestedBy: { id: editor.id, name: 'Editor' } },
    ]);
  });

  it('is for editors only', async () => {
    const { boardId, commenter, viewer, outsider, ids } = await boardWithNotes();
    const before = stack.enqueued.length;
    for (const [token, status] of [
      [viewer.token, 403],
      [commenter.token, 403],
      [outsider.token, 403],
      [undefined, 401],
    ] as const) {
      expect((await cluster(boardId, token, ids)).status).toBe(status);
      const list = await stack.request('GET', `/boards/${boardId}/ai/jobs`, { token });
      expect(list.status).toBe(status);
    }
    expect(stack.enqueued).toHaveLength(before);
  });

  it('asks the backup model after a bad answer', async () => {
    const { boardId, editor, ids } = await boardWithNotes();
    const asked: string[] = [];
    respond = async (request) => {
      asked.push(request.model);
      return request.model === 'main' ? { themes: [], notes: {} } : goodAnswer(request);
    };
    expect(await finishedJob(boardId, editor, ids)).toMatchObject({ status: 'succeeded' });
    expect(asked).toEqual(['main', 'backup']);
  });

  it('changes nothing after two bad answers', async () => {
    const { boardId, editor, ids } = await boardWithNotes();
    const before = await stack.objects(boardId, editor.token);
    respond = async () => ({ nonsense: true });
    expect(await finishedJob(boardId, editor, ids)).toMatchObject({
      status: 'failed',
      error: 'The AI could not group these notes. Nothing was changed. Please try again.',
    });
    expect(await stack.objects(boardId, editor.token)).toEqual(before);
  });

  it('fails when fewer than two notes have text', async () => {
    const { boardId, editor, ids } = await boardWithNotes();
    expect(await finishedJob(boardId, editor, [ids[0]!, 'gone'])).toMatchObject({
      status: 'failed',
      error: 'There are not enough notes with text to group.',
    });
  });

  it('skips a note deleted while the model thinks', async () => {
    const { boardId, editor, ids } = await boardWithNotes();
    respond = async (request) => {
      await stack.request('DELETE', `/boards/${boardId}/objects/${ids[0]}`, {
        token: editor.token,
      });
      return goodAnswer(request);
    };
    const row = await finishedJob(boardId, editor, ids);
    expect(row).toMatchObject({ status: 'succeeded', result: { groups: 2, notes: 3 } });
    const objects = await stack.objects(boardId, editor.token);
    expect(objects.some((object) => object.id === ids[0])).toBe(false);
  });

  it('changes nothing for an editor demoted while the model thinks', async () => {
    const { boardId, owner, editor, ids } = await boardWithNotes();
    const before = await stack.objects(boardId, owner.token);
    respond = async (request) => {
      await stack.ok(z.unknown(), 'PATCH', `/boards/${boardId}/members/${editor.id}`, {
        token: owner.token,
        body: { role: 'viewer' },
      });
      return goodAnswer(request);
    };
    expect(await finishedJob(boardId, editor, ids)).toMatchObject({
      status: 'failed',
      error: 'You can no longer edit this board.',
    });
    expect(await stack.objects(boardId, owner.token)).toEqual(before);
  });
});

/** Starts a job of another kind, which must be accepted, and waits for it to end. */
async function finished(boardId: string, user: TestUser, kind: string, body: unknown) {
  const response = await stack.request('POST', `/boards/${boardId}/ai/${kind}`, {
    token: user.token,
    body,
  });
  expect(response.status).toBe(202);
  const job = aiJobSchema.safeParse(response.body);
  if (!job.success) throw job.error;
  await stack.aiIdle();
  return jobRow(job.data.id);
}

const byId = (objects: BoardObject[]) => [...objects].sort((a, b) => a.id.localeCompare(b.id));

const DIAGRAM = {
  supported: true,
  title: 'Signing in',
  nodes: [
    { id: 'a', label: 'Person', kind: 'user' },
    { id: 'b', label: 'API', kind: 'service' },
    { id: 'c', label: 'Users', kind: 'database' },
  ],
  edges: [
    { from: 'a', to: 'b', label: 'signs in' },
    { from: 'b', to: 'c', label: '' },
  ],
};
const SUMMARY = {
  title: 'Pets',
  summary: 'The notes are about cats and dogs.',
  actions: [{ text: 'Feed the cats', owner: 'Asha' }],
};
const description = { text: 'A person signs in through the API', at: { x: 0, y: 900 } };

describe('diagrams and summaries', () => {
  it.each([
    {
      kind: 'diagram',
      answer: DIAGRAM,
      result: { nodes: 3, edges: 2 },
      texts: ['Signing in', 'Person', 'API', 'Users', 'signs in', ''],
    },
    {
      kind: 'summary',
      answer: SUMMARY,
      result: { actions: 1 },
      texts: ['Pets', SUMMARY.summary, 'Action items', 'Feed the cats — Asha'],
    },
  ])('lands a $kind live, and another editor can undo it', async (expected) => {
    const { boardId, owner, editor, ids } = await boardWithNotes();
    const before = byId(await stack.objects(boardId, owner.token));
    const other = await stack.connect(boardId, owner.token);
    respond = async () => expected.answer;

    const body = expected.kind === 'diagram' ? description : { objectIds: ids };
    const row = await finished(boardId, editor, expected.kind, body);
    expect(row).toMatchObject({ status: 'succeeded', result: expected.result, error: null });

    const added = () =>
      listObjects(other.doc).filter((object) => !before.some((old) => old.id === object.id));
    await waitFor(() => added().length === expected.texts.length, 'the new objects');
    expect(added().map((object) => object.text)).toEqual(expect.arrayContaining(expected.texts));
    // The notes stay where they were.
    expect(byId(other.objects().filter((object) => ids.includes(object.id)))).toEqual(before);

    expect(undoAiEdit(other.doc, row.id, 'test')).toBe(true);
    await other.acked();
    expect(byId(await stack.objects(boardId, editor.token))).toEqual(before);
    other.destroy();
  });

  it('says so when there is nothing to draw, without asking again', async () => {
    const { boardId, editor } = await boardWithNotes();
    const before = await stack.objects(boardId, editor.token);
    let calls = 0;
    respond = async () => {
      calls++;
      return { supported: false, title: '', nodes: [], edges: [] };
    };
    expect(await finished(boardId, editor, 'diagram', description)).toMatchObject({
      status: 'failed',
      error:
        'The AI can only draw diagrams, such as a flowchart or how parts of a system connect. ' +
        'Describe the steps or the parts.',
    });
    expect(calls).toBe(1);
    expect(await stack.objects(boardId, editor.token)).toEqual(before);
  });

  it('are for editors only', async () => {
    const { boardId, commenter, viewer, ids } = await boardWithNotes();
    const queued = stack.enqueued.length;
    for (const { token } of [viewer, commenter]) {
      for (const [kind, body] of [
        ['diagram', description],
        ['summary', { objectIds: ids }],
      ] as const) {
        const path = `/boards/${boardId}/ai/${kind}`;
        expect((await stack.request('POST', path, { token, body })).status).toBe(403);
      }
    }
    expect(stack.enqueued).toHaveLength(queued);
  });
});

describe('limits', () => {
  it('runs one job at a time for each person', async () => {
    const { boardId, owner, editor, ids } = await boardWithNotes();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    respond = async (request) => {
      await held;
      return goodAnswer(request);
    };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => cluster(boardId, editor.token, ids)),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([202, 409, 409, 409, 409]);
    expect(responses.find((r) => r.status === 409)?.body).toMatchObject({
      error: { message: 'Your last AI request is still running.' },
    });
    // Someone else is not held up.
    expect((await cluster(boardId, owner.token, ids)).status).toBe(202);
    release();
    await stack.aiIdle();
  });

  it('does not let parallel requests pass the daily limit', async () => {
    const { boardId, editor, ids } = await boardWithNotes();
    await stack.db.insert(aiJobs).values(
      Array.from({ length: MAX_AI_JOBS_PER_DAY - 1 }, () => ({
        boardId,
        kind: 'cluster' as const,
        status: 'failed' as const,
        input: {},
        requestedBy: editor.id,
      })),
    );
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => cluster(boardId, editor.token, ids)),
    );
    await stack.aiIdle();
    expect(responses.filter((r) => r.status === 202)).toHaveLength(1);
    const next = await cluster(boardId, editor.token, ids);
    expect(next).toMatchObject({
      status: 429,
      body: {
        error: { message: 'You have used your 10 AI requests for today. Try again tomorrow.' },
      },
    });
  });
});

describe('the queue', () => {
  it('waits out a rate limit and then succeeds', async () => {
    const rootEnv = fileURLToPath(new URL('../.env', import.meta.url));
    if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
    const url = process.env.REDIS_URL ?? 'redis://localhost:6380';

    // This stack only queues, so the job is left for the real worker.
    const quiet = await startStack();
    const queueName = `ai-test-${randomUUID()}`;
    const connection = new Redis(url, { maxRetriesPerRequest: null });
    const queue = new Queue(queueName, { connection });
    const news: AiJob[] = [];
    let calls = 0;
    const ignore = () => {};
    const worker = createAiWorker({
      connection,
      queueName,
      db: quiet.db,
      sync: {
        ...quiet.syncClient,
        aiJobChanged: async (_boardId, job) => void news.push(job),
      },
      provider: {
        generate: async (request) => {
          // Both models, the first time round.
          if (++calls <= 2) throw new LLMError('rate_limited', 'Rate limited', 500);
          return goodAnswer(request);
        },
      },
      models: { main: 'main', backup: 'backup' },
      logger: { info: ignore, warn: ignore, error: ignore },
    });

    try {
      const { boardId, editor } = await quiet.createTeam();
      const ids = [
        await quiet.postObject(boardId, editor.token, sticky('cats purr')),
        await quiet.postObject(boardId, editor.token, sticky('dogs bark', { x: 300 })),
      ];
      const response = await quiet.request('POST', `/boards/${boardId}/ai/cluster`, {
        token: editor.token,
        body: { objectIds: ids },
      });
      expect(response.status).toBe(202);
      const jobId = quiet.enqueued[0]!;
      await queue.add('ai', { jobId }, { attempts: 1 });

      await waitFor(() => news.some((job) => job.status === 'succeeded'), 'the job to succeed');
      expect(news.map((job) => `${job.status} ${job.progress}`)).toEqual([
        'running 10',
        'running 30',
        'queued 0',
        'running 10',
        'running 30',
        'running 80',
        'succeeded 100',
      ]);
      expect(calls).toBe(3);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
      connection.disconnect();
      await quiet.stop();
    }
  });
});
