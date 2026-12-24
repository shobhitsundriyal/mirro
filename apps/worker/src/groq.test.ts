import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createGroqProvider } from './groq';

let reply: (res: ServerResponse) => void;
let seen: { url: string | undefined; headers: IncomingHttpHeaders; body: unknown };

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    seen = { url: req.url, headers: req.headers, body: JSON.parse(body) };
    reply(res);
  });
});

let baseUrl: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

// Kept by hand: the last test reads what all the others logged.
const logged: unknown[] = [];
const log = (...args: unknown[]) => void logged.push(args);
const logger = { info: log, warn: log, error: log };
const request = {
  model: 'some/model',
  system: 'SYSTEM',
  user: 'SECRET NOTE',
  name: 'groups',
  schema: { type: 'object' },
  maxTokens: 100,
};

const provider = (apiKey: string | undefined = 'test-key', timeoutMs?: number) =>
  createGroqProvider({ apiKey, baseUrl, logger, ...(timeoutMs && { timeoutMs }) });

const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
  reply = (res) => res.writeHead(status, headers).end(JSON.stringify(body));
};

const answer = (content: string, finishReason = 'stop') => ({
  choices: [{ message: { content }, finish_reason: finishReason }],
  usage: { total_tokens: 12 },
});

describe('groq provider', () => {
  it('asks for strict structured output and returns the parsed answer', async () => {
    send(200, answer('{"a":1}'));
    expect(await provider().generate(request)).toEqual({ a: 1 });
    expect(seen.url).toBe('/v1/chat/completions');
    expect(seen.headers.authorization).toBe('Bearer test-key');
    expect(seen.body).toEqual({
      model: 'some/model',
      messages: [
        { role: 'system', content: 'SYSTEM' },
        { role: 'user', content: 'SECRET NOTE' },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'groups', strict: true, schema: { type: 'object' } },
      },
      reasoning_effort: 'low',
      include_reasoning: false,
      temperature: 0.2,
      max_completion_tokens: 100,
    });
  });

  it.each([
    [429, { 'retry-after': '7' }, { kind: 'rate_limited', retryAfterMs: 7000 }],
    [429, {}, { kind: 'rate_limited', retryAfterMs: 30_000 }],
    [429, { 'retry-after': 'soon' }, { kind: 'rate_limited', retryAfterMs: 30_000 }],
    [413, {}, { kind: 'too_large' }],
    [500, {}, { kind: 'failed' }],
    [401, {}, { kind: 'failed' }],
  ])('turns status %i with %o into an error', async (status, headers, error) => {
    send(status, { error: 'SECRET BODY' }, headers as Record<string, string>);
    await expect(provider().generate(request)).rejects.toMatchObject(error);
  });

  it.each([
    [answer('{"a":1}', 'length'), 'bad_output'],
    [answer('not json'), 'bad_output'],
    [{ choices: [] }, 'failed'],
  ])('rejects %o', async (body, kind) => {
    send(200, body);
    await expect(provider().generate(request)).rejects.toMatchObject({ kind });
  });

  it('gives up on a slow answer', async () => {
    reply = () => {};
    await expect(provider('test-key', 50).generate(request)).rejects.toMatchObject({
      kind: 'failed',
    });
  });

  it('is not configured without a key', async () => {
    await expect(provider('').generate(request)).rejects.toMatchObject({ kind: 'not_configured' });
  });

  it('logs neither the text, the key nor the answer', () => {
    const all = JSON.stringify(logged);
    expect(all).toContain('some/model');
    expect(all).not.toMatch(/SECRET|test-key|"a":1/);
  });
});
