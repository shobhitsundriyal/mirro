import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { InvalidObjectError } from '@mirro/shared';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createInternalHandler, HttpError, type InternalService } from './internal.js';

const secret = 's'.repeat(32);
const boardId = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';
const service = {
  apply: vi.fn<InternalService['apply']>(),
  objects: vi.fn<InternalService['objects']>(),
  saveVersion: vi.fn<InternalService['saveVersion']>(),
  commentsChanged: vi.fn<InternalService['commentsChanged']>(),
  applyAiEdit: vi.fn<InternalService['applyAiEdit']>(),
  aiJobChanged: vi.fn<InternalService['aiJobChanged']>(),
  accessChanged: vi.fn<InternalService['accessChanged']>(),
  closeBoard: vi.fn<InternalService['closeBoard']>(),
};
const validApply = JSON.stringify({ origin: 'test', ops: [{ op: 'delete', id: 'a' }] });

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(
    createInternalHandler({ secret, service, logger: pino({ level: 'silent' }) }),
  );
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}/internal`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => vi.resetAllMocks());

function call(path: string, body?: string, authorization = `Bearer ${secret}`, method?: string) {
  return fetch(`${base}${path}`, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: { authorization },
    ...(body !== undefined && { body }),
  });
}

describe('internal API', () => {
  it.each(['', 'Bearer wrong', secret, `Bearer ${secret}x`])(
    'rejects authorization %j with 401',
    async (authorization) => {
      for (const path of [`/boards/${boardId}/objects`, '/nope']) {
        expect((await call(path, undefined, authorization)).status).toBe(401);
      }
      expect(service.objects).not.toHaveBeenCalled();
    },
  );

  it('routes every endpoint', async () => {
    service.apply.mockResolvedValue([{ id: 'a', applied: false }]);
    service.objects.mockResolvedValue([]);

    const applied = await call(`/boards/${boardId}/apply`, validApply);
    expect(await applied.json()).toEqual({ results: [{ id: 'a', applied: false }] });
    expect(await (await call(`/boards/${boardId}/objects`)).json()).toEqual({ objects: [] });
    const version = { id: boardId, createdAt: '2026-01-01T00:00:00.000Z' };
    service.saveVersion.mockResolvedValue(version);
    const request = { label: 'v1', createdBy: null };
    const saved = await call(`/boards/${boardId}/versions`, JSON.stringify(request));
    expect(saved.status).toBe(201);
    expect(await saved.json()).toEqual(version);
    expect(service.saveVersion).toHaveBeenCalledWith(boardId, request);
    expect((await call(`/boards/${boardId}/versions`, '{"label":""}')).status).toBe(400);
    const comments = JSON.stringify({ notifyUserIds: [boardId] });
    expect((await call(`/boards/${boardId}/comments`, comments)).status).toBe(204);
    expect(service.commentsChanged).toHaveBeenCalledWith(boardId, [boardId]);
    expect((await call(`/boards/${boardId}/comments`, '{}')).status).toBe(400);
    service.applyAiEdit.mockResolvedValue({ applied: true });
    const edit = { jobId: boardId, kind: 'cluster', requestedBy: null, create: [], move: [] };
    const edited = await call(`/boards/${boardId}/aiedits`, JSON.stringify(edit));
    expect(edited.status).toBe(200);
    expect(await edited.json()).toEqual({ applied: true });
    expect(service.applyAiEdit).toHaveBeenCalledWith(boardId, edit);
    expect((await call(`/boards/${boardId}/aiedits`, '{}')).status).toBe(400);
    const job = {
      id: boardId,
      kind: 'summary',
      status: 'running',
      progress: 50,
      error: null,
      requestedBy: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    expect((await call(`/boards/${boardId}/aijobs`, JSON.stringify({ job }))).status).toBe(204);
    expect(service.aiJobChanged).toHaveBeenCalledWith(boardId, job);
    expect((await call(`/boards/${boardId}/aijobs`, '{}')).status).toBe(400);
    expect((await call(`/boards/${boardId}/close`, '')).status).toBe(204);
    const changed = await call('/access-changed', JSON.stringify({ userId: boardId }));
    expect(changed.status).toBe(204);
    expect(service.accessChanged).toHaveBeenCalledWith(boardId);
  });

  it('answers 404 for a wrong path, method or board id', async () => {
    for (const [path, method] of [
      ['/nope', 'GET'],
      [`/boards/${boardId}/apply`, 'GET'],
      [`/boards/${boardId}/objects`, 'DELETE'],
      ['/boards/not-a-uuid/objects', 'GET'],
    ] as const) {
      expect((await call(path, undefined, undefined, method)).status).toBe(404);
    }
  });

  it('answers 400 for bad JSON and for a bad body', async () => {
    const bad = await call(`/boards/${boardId}/apply`, '{');
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: 'invalid_json' } });

    const wrong = await call(`/boards/${boardId}/apply`, '{"ops":[],"origin":"x"}');
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({
      error: { code: 'validation_error', issues: [{ path: ['ops'] }] },
    });
    expect(service.apply).not.toHaveBeenCalled();
  });

  it('answers 413 above 5 MB', async () => {
    const res = await call(`/boards/${boardId}/apply`, 'x'.repeat(5 * 1024 * 1024 + 1));
    expect(res.status).toBe(413);
  });

  it('maps service errors, hiding the details of unexpected ones', async () => {
    service.apply.mockRejectedValueOnce(new InvalidObjectError([{ path: ['x'], message: 'no' }]));
    const invalid = await call(`/boards/${boardId}/apply`, validApply);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { issues: [{ path: ['x'] }] } });

    service.apply.mockRejectedValueOnce(new HttpError(503, 'unavailable', 'later'));
    expect((await call(`/boards/${boardId}/apply`, validApply)).status).toBe(503);

    service.apply.mockRejectedValueOnce(new Error('secret detail'));
    const unexpected = await call(`/boards/${boardId}/apply`, validApply);
    expect(unexpected.status).toBe(500);
    expect(await unexpected.text()).not.toContain('secret detail');
  });
});
