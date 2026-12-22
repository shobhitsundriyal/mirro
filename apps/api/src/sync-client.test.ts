import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncClient } from './sync-client.js';

const client = createSyncClient({ url: 'http://sync.test/', secret: 'internal-secret' });

function respond(status: number, body?: unknown) {
  const text = typeof body === 'string' ? body : body === undefined ? null : JSON.stringify(body);
  const fetch = vi.fn().mockResolvedValue(new Response(text, { status }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('sync client', () => {
  it('sends the secret and returns the validated response', async () => {
    const fetch = respond(200, { results: [{ id: 'a', applied: true }] });
    const request = { ops: [{ op: 'delete' as const, id: 'a' }], origin: 'rest:u' };

    await expect(client.apply('b1', request)).resolves.toEqual({
      results: [{ id: 'a', applied: true }],
    });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://sync.test/internal/boards/b1/apply');
    expect(init.headers.authorization).toBe('Bearer internal-secret');
    expect(JSON.parse(init.body)).toEqual(request);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('accepts 204 for the notifications', async () => {
    respond(204);
    await expect(client.accessChanged('u')).resolves.toBeUndefined();
    respond(204);
    await expect(client.closeBoard('b')).resolves.toBeUndefined();
  });

  it('carries the status, message and issues of an error', async () => {
    const issues = [{ path: ['variant'], message: 'Not a variant' }];
    respond(400, { error: { code: 'bad_request', message: 'Invalid object', issues } });
    await expect(client.listObjects('b')).rejects.toMatchObject({
      status: 400,
      message: 'Invalid object',
      issues,
    });
  });

  it.each([
    ['an unexpected shape', 200, { objects: 'no' }, 200],
    ['a non-JSON success', 200, '<html>', 200],
    ['a 404 from something that is not sync', 404, 'Not Found', 502],
  ])('rejects %s', async (_name, status, body, expected) => {
    respond(status, body);
    await expect(client.listObjects('b')).rejects.toMatchObject({ status: expected });
  });

  it('reports an unreachable server with a null status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(client.listObjects('b')).rejects.toMatchObject({ status: null });
  });
});
