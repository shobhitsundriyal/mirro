import type { Db } from '@mirro/db';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type HealthChecks } from './app.js';
import type { SyncClient } from '@mirro/shared/sync-client';

const apps: ReturnType<typeof buildApp>[] = [];

function makeApp(checks: HealthChecks) {
  const app = buildApp({
    checks,
    corsOrigin: 'http://localhost:5173',
    db: {} as Db,
    jwtSecret: 'test-secret-test-secret-test-secret',
    sync: {} as SyncClient,
    aiQueue: { add: async () => {} },
    evalHooks: false,
  });
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('GET /health', () => {
  it('returns 200 when every check passes', async () => {
    const app = makeApp({
      db: async () => undefined,
      redis: async () => 'PONG',
    });

    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', checks: { db: 'ok', redis: 'ok' } });
  });

  it('returns 503 with the failing check marked as error', async () => {
    const app = makeApp({
      db: async () => {
        throw new Error('connection refused');
      },
      redis: async () => 'PONG',
    });

    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'degraded', checks: { db: 'error', redis: 'ok' } });
  });

  it('times out a hanging check instead of hanging the request', { timeout: 10_000 }, async () => {
    const app = makeApp({
      db: async () => undefined,
      redis: () => new Promise<never>(() => {}),
    });

    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'degraded', checks: { db: 'ok', redis: 'error' } });
  });
});
