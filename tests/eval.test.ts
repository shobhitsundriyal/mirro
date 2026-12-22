// The grader hooks of PLAN.md section 10.
import { boardObjectSchema, evalSessionSchema, objectsResponseSchema } from '@mirro/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { shape } from './helpers/shape';
import { startStack, type Stack } from './helpers/stack';
import { sticky } from './helpers/ws';

const idOnly = z.strictObject({ id: z.string().min(1) });

let stack: Stack;
let disabled: Stack;
beforeAll(async () => {
  [stack, disabled] = await Promise.all([startStack(), startStack({ evalHooks: false })]);
});
afterAll(async () => {
  await Promise.all([stack?.stop(), disabled?.stop()]);
});

async function session() {
  return shape(evalSessionSchema, (await stack.request('POST', '/eval/session')).body);
}

describe('POST /api/eval/session', () => {
  it.each([
    ['no body', {}],
    ['an empty body and a JSON content type', { headers: { 'content-type': 'application/json' } }],
  ])('works with %s', async (_, options) => {
    const response = await stack.request('POST', '/eval/session', options);

    expect(response.status).toBe(201);
    const body = shape(evalSessionSchema.strict(), response.body);
    const tokens = [body.owner_token, body.editor_token, body.commenter_token, body.viewer_token];
    expect(new Set(tokens).size).toBe(4);
    for (const token of tokens) {
      expect(await stack.objects(body.board_id, token)).toEqual([]);
    }
  });

  it('creates a separate board each time', async () => {
    const [a, b] = await Promise.all([session(), session()]);

    expect(a.board_id).not.toBe(b.board_id);
    const path = `/boards/${b.board_id}/objects`;
    const read = await stack.request('GET', path, { token: a.owner_token });
    expect(read.status).toBe(403);
  });
});

describe('object hooks', () => {
  it('creates, reads and patches an object', async () => {
    const { board_id, editor_token, viewer_token } = await session();
    const path = `/boards/${board_id}/objects`;

    const created = await stack.request('POST', path, {
      token: editor_token,
      body: { type: 'sticky', x: 1, y: 2, w: 3, h: 4, text: 'hello' },
    });
    expect(created.status).toBe(201);
    const { id } = shape(idOnly, created.body);

    const read = await stack.request('GET', path, { token: viewer_token });
    expect(read.status).toBe(200);
    expect(shape(objectsResponseSchema, read.body).objects).toEqual([
      expect.objectContaining({ id, type: 'sticky', x: 1, y: 2, w: 3, h: 4, text: 'hello' }),
    ]);

    const patched = await stack.request('PATCH', `${path}/${id}`, {
      token: editor_token,
      body: { x: 50, text: 'changed' },
    });
    expect(patched.status).toBe(200);
    expect(shape(idOnly, patched.body).id).toBe(id);

    const [object] = await stack.objects(board_id, viewer_token);
    expect(shape(boardObjectSchema, object)).toMatchObject({ x: 50, y: 2, text: 'changed' });
  });

  it('refuses writes from commenters and viewers with 403', async () => {
    const { board_id, owner_token, commenter_token, viewer_token } = await session();
    const path = `/boards/${board_id}/objects`;
    const id = await stack.postObject(board_id, owner_token, sticky('original'));

    for (const token of [commenter_token, viewer_token]) {
      const post = await stack.request('POST', path, { token, body: sticky('no') });
      const patch = await stack.request('PATCH', `${path}/${id}`, { token, body: { text: 'no' } });
      expect([post.status, patch.status]).toEqual([403, 403]);
    }
    expect((await stack.objects(board_id, owner_token)).map((o) => o.text)).toEqual(['original']);
  });

  it('does not exist when EVAL_HOOKS is off', async () => {
    const owner = await disabled.createUser();
    const boardId = await disabled.createBoard(owner);
    const token = owner.token;
    const path = `/boards/${boardId}/objects`;

    const responses = await Promise.all([
      disabled.request('POST', '/eval/session'),
      disabled.request('GET', path, { token }),
      disabled.request('POST', path, { token, body: sticky('no') }),
      disabled.request('PATCH', `${path}/some-id`, { token, body: { x: 1 } }),
    ]);

    expect(responses.map((r) => r.status)).toEqual([404, 404, 404, 404]);
  });
});
