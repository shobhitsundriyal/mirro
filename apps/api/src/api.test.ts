import { getBoardAccess, type Db } from '@mirro/db';
import { signToken } from '@mirro/shared/token';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, redactUrl, type AppDeps } from './app.js';
import { SyncError, type SyncClient } from '@mirro/shared/sync-client';

vi.mock('@mirro/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mirro/db')>()),
  getBoardAccess: vi.fn(),
}));

const SECRET = 'test-secret-test-secret-test-secret';
const BOARD = '6f1c1b6e-2f0a-4c57-9d55-0a6d3b0c9a11';
const USER = '0b9d2f64-9b59-4a86-9a2d-2f7f6f0f4a22';
const OBJECT = { type: 'sticky', x: 0, y: 0, w: 10, h: 10, text: 'hi' };

const apps: ReturnType<typeof buildApp>[] = [];

function makeApp(overrides: Partial<AppDeps> = {}) {
  const app = buildApp({
    checks: { db: async () => undefined, redis: async () => undefined },
    corsOrigin: 'http://localhost:5173',
    db: {} as Db,
    jwtSecret: SECRET,
    sync: {} as SyncClient,
    aiQueue: { add: async () => {} },
    evalHooks: true,
    ...overrides,
  });
  apps.push(app);
  return app;
}

const bearer = async () => ({ authorization: `Bearer ${await signToken(USER, SECRET)}` });
const as = (role: 'owner' | 'editor' | 'viewer' | null, exists = true) =>
  vi.mocked(getBoardAccess).mockResolvedValue({ exists, role });

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('errors', () => {
  it('uses one shape for unknown routes, invalid input and bad JSON', async () => {
    const app = makeApp();
    const missing = await app.inject({ url: '/api/nope' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: { code: 'not_found', message: 'Route not found' } });

    const invalid = await app.inject({ method: 'POST', url: '/api/auth/signup', payload: {} });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.issues[0].path).toEqual(['body', 'email']);

    const malformed = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('bad_request');
  });

  it('hides the details of an unexpected failure', async () => {
    vi.mocked(getBoardAccess).mockRejectedValue(new Error('secret detail'));
    const res = await makeApp().inject({
      url: `/api/boards/${BOARD}/objects`,
      headers: await bearer(),
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: { code: 'internal_error', message: 'Internal server error' },
    });
  });
});

describe('authentication and roles', () => {
  it.each([
    '/api/auth/me',
    '/api/workspaces',
    '/api/boards',
    `/api/boards/${BOARD}`,
    `/api/boards/${BOARD}/members`,
    `/api/boards/${BOARD}/invites`,
    `/api/workspaces/${BOARD}/invites`,
    `/api/boards/${BOARD}/share-links`,
    `/api/boards/${BOARD}/objects`,
    `/api/boards/${BOARD}/versions`,
    `/api/boards/${BOARD}/comments`,
    '/api/notifications',
  ])('401 without a valid token on %s', async (url) => {
    const app = makeApp();
    for (const headers of [{}, { authorization: 'Bearer nonsense' }]) {
      const res = await app.inject({ url, headers });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('unauthorized');
    }
  });

  it('answers 400, 404 and 403 as appropriate', async () => {
    const app = makeApp();
    const headers = await bearer();
    const create = { method: 'POST' as const, url: `/api/boards/${BOARD}/objects`, headers };

    const badId = await app.inject({ url: '/api/boards/nope/objects', headers });
    expect(badId.statusCode).toBe(400);

    as(null, false);
    expect((await app.inject({ ...create, payload: OBJECT })).statusCode).toBe(404);
    as('viewer');
    expect((await app.inject({ ...create, payload: OBJECT })).statusCode).toBe(403);
  });
});

describe('eval hooks', () => {
  it('are absent when disabled', async () => {
    const app = makeApp({ evalHooks: false });
    for (const [method, url] of [
      ['POST', '/api/eval/session'],
      ['GET', `/api/boards/${BOARD}/objects`],
      ['PATCH', `/api/boards/${BOARD}/objects/a`],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(404);
    }
  });

  it('writes through sync with the caller as author and origin', async () => {
    as('editor');
    const apply = vi.fn().mockResolvedValue({ results: [{ id: 'obj-1', applied: true }] });
    const res = await makeApp({ sync: { apply } as unknown as SyncClient }).inject({
      method: 'POST',
      url: `/api/boards/${BOARD}/objects`,
      headers: await bearer(),
      payload: OBJECT,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ id: 'obj-1' });
    expect(apply).toHaveBeenCalledWith(BOARD, {
      ops: [{ op: 'create', object: OBJECT, createdBy: USER }],
      origin: `rest:${USER}`,
    });
  });

  it.each([
    [new SyncError(400, 'Invalid object', [{ path: ['variant'], message: 'no' }]), 400],
    [new SyncError(404, 'Board not found'), 404],
    [new SyncError(401, 'Bad secret'), 502],
    [new SyncError(null, 'Sync is unreachable'), 503],
  ])('maps %o to %i', async (error, status) => {
    as('editor');
    const apply = vi.fn().mockRejectedValue(error);
    const res = await makeApp({ sync: { apply } as unknown as SyncClient }).inject({
      method: 'PATCH',
      url: `/api/boards/${BOARD}/objects/obj-1`,
      headers: await bearer(),
      payload: { x: 1 },
    });
    expect(res.statusCode).toBe(status);
    if (status === 400) expect(res.json().error.issues).toEqual(error.issues);
  });

  it('404 when the object is gone, including a DELETE with an empty JSON body', async () => {
    as('editor');
    const apply = vi.fn().mockResolvedValue({ results: [{ id: 'obj-1', applied: false }] });
    const res = await makeApp({ sync: { apply } as unknown as SyncClient }).inject({
      method: 'DELETE',
      url: `/api/boards/${BOARD}/objects/obj-1`,
      headers: { ...(await bearer()), 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('http hardening', () => {
  it('allows PUT, PATCH and DELETE across origins', async () => {
    const res = await makeApp().inject({
      method: 'OPTIONS',
      url: `/api/boards/${BOARD}`,
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'DELETE' },
    });
    const allowed = res.headers['access-control-allow-methods'];
    for (const method of ['PUT', 'PATCH', 'DELETE']) expect(allowed).toContain(method);
  });

  it('sets security headers', async () => {
    const res = await makeApp().inject({ url: '/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('rate limits login but nothing else', async () => {
    const app = makeApp({ authRateLimitMax: 2 });
    const login = () => app.inject({ method: 'POST', url: '/api/auth/login', payload: {} });
    expect((await login()).statusCode).toBe(400);
    expect((await login()).statusCode).toBe(400);
    const limited = await login();
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe('rate_limited');
    for (let i = 0; i < 30; i++) {
      expect((await app.inject({ url: '/api/boards' })).statusCode).toBe(401);
    }
  });

  const loginFrom = (app: ReturnType<typeof buildApp>, forwardedFor: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': forwardedFor },
      payload: {},
    });

  it('limits each forwarded client separately behind a trusted proxy', async () => {
    const app = makeApp({ authRateLimitMax: 1, trustProxy: true });
    expect((await loginFrom(app, '203.0.113.1')).statusCode).toBe(400);
    expect((await loginFrom(app, '203.0.113.2')).statusCode).toBe(400);
    expect((await loginFrom(app, '203.0.113.1')).statusCode).toBe(429);
    // Only the right-most entry, the one the proxy added, counts.
    expect((await loginFrom(app, '198.51.100.9, 203.0.113.1')).statusCode).toBe(429);
  });

  it('ignores X-Forwarded-For without a trusted proxy', async () => {
    const app = makeApp({ authRateLimitMax: 1 });
    expect((await loginFrom(app, '203.0.113.1')).statusCode).toBe(400);
    expect((await loginFrom(app, '203.0.113.2')).statusCode).toBe(429);
  });

  it('limits eval sessions to 120 a minute', async () => {
    const ids = { owner: USER, editor: USER, commenter: USER, viewer: USER };
    const db = { transaction: async () => ({ boardId: BOARD, ids }) } as unknown as Db;
    const app = makeApp({ db });
    const session = () => app.inject({ method: 'POST', url: '/api/eval/session' });
    for (let i = 0; i < 120; i++) expect((await session()).statusCode).toBe(201);
    expect((await session()).statusCode).toBe(429);
  });

  it('keeps share-link tokens out of logged URLs', () => {
    expect(redactUrl('/api/share-links/abc_-1/join')).toBe('/api/share-links/[redacted]/join');
    expect(redactUrl('/api/boards/1/share-links/abc?x=1')).toBe(
      '/api/boards/1/share-links/[redacted]?x=1',
    );
  });
});
