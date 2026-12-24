// The graders' load test over REST, with a browser watching the board.
import { boardObjectSchema, type CreateObjectInput } from '@mirro/shared';
import { z } from 'zod';

import { createObject, objects, request } from '../helpers/api';
import { expectDrawn } from '../helpers/canvas';
import { expect, test } from '../helpers/fixtures';

const COUNT = 50;

const rect = (i: number): CreateObjectInput => ({
  type: 'rect',
  x: 20 + (i % 10) * 110,
  y: 20 + Math.floor(i / 10) * 80,
  w: 100,
  h: 60,
  text: `post ${i}`,
});

const createdSchema = z.object({ id: z.string() });

test('parallel POSTs and PATCHes are all kept and shown live', async ({ board, open }) => {
  const { page } = await open('viewer');
  const path = `/boards/${board.id}/objects`;
  const token = (i: number) => (i % 2 ? board.tokens.editor : board.tokens.owner);
  const indexes = Array.from({ length: COUNT }, (_, i) => i);

  const posts = await Promise.all(indexes.map((i) => request('POST', path, token(i), rect(i))));
  expect(posts.map((response) => response.status)).toEqual(Array(COUNT).fill(201));
  const ids = await Promise.all(
    posts.map(async (response) => {
      const parsed = createdSchema.safeParse(await response.json());
      expect(parsed.success).toBe(true);
      return parsed.data!.id;
    }),
  );
  expect(new Set(ids).size).toBe(COUNT);

  const patches = await Promise.all(
    ids.map((id, i) =>
      request('PATCH', `${path}/${id}`, token(i + 1), { y: rect(i).y + 10, text: `patched ${i}` }),
    ),
  );
  expect(patches.map((response) => response.status)).toEqual(Array(COUNT).fill(200));

  const stored = await objects(board);
  expect(stored).toHaveLength(COUNT);
  const byId = new Map(stored.map((object) => [object.id, object]));
  ids.forEach((id, i) => {
    const object = byId.get(id)!;
    expect(boardObjectSchema.safeParse(object).success).toBe(true);
    expect(object).toMatchObject({ x: rect(i).x, y: rect(i).y + 10, text: `patched ${i}` });
  });
  await expectDrawn(page, stored);
});

test('a viewer and a commenter cannot write over REST', async ({ board }) => {
  const id = await createObject(board, rect(0));
  const before = await objects(board);
  const path = `/boards/${board.id}/objects`;
  for (const role of ['viewer', 'commenter'] as const) {
    const post = await request('POST', path, board.tokens[role], rect(1));
    const patch = await request('PATCH', `${path}/${id}`, board.tokens[role], { text: 'changed' });
    expect([role, post.status, patch.status]).toEqual([role, 403, 403]);
  }
  expect(await objects(board)).toEqual(before);
});
