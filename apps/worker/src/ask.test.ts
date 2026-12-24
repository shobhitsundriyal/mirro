import { describe, expect, it, vi } from 'vitest';

import { ask, type Checked } from './ask';
import { LLMError } from './llm';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const request = { system: '', user: '', name: 'n', schema: {}, maxTokens: 1 };
const check = (answer: unknown): Checked<unknown> =>
  answer === 'good' ? { ok: true, value: answer } : { ok: false, reason: 'bad' };

/** A provider that gives these, one per call. */
function run(...results: unknown[]) {
  const generate = vi.fn(async () => {
    const result = results.shift();
    if (result instanceof Error) throw result;
    return result;
  });
  const deps = { provider: { generate }, models: { main: 'a', backup: 'b' }, logger };
  return { answer: ask(deps, request, check), generate };
}

const limited = (ms: number) => new LLMError('rate_limited', '', ms);
const failed = new LLMError('failed', '');

describe('ask', () => {
  it('asks only the main model when it answers well', async () => {
    const { answer, generate } = run('good');
    expect(await answer).toBe('good');
    expect(generate).toHaveBeenCalledExactlyOnceWith({ ...request, model: 'a' });
  });

  it.each([['bad'], [failed], [limited(5)]])('tries the backup after %o', async (first) => {
    const { answer, generate } = run(first, 'good');
    expect(await answer).toBe('good');
    expect(generate).toHaveBeenLastCalledWith({ ...request, model: 'b' });
  });

  it.each([
    [['bad', 'bad'], { kind: 'bad_output' }],
    [[limited(9000), limited(2000)], { kind: 'rate_limited', retryAfterMs: 2000 }],
    [[limited(9000), failed], { kind: 'failed' }],
    [['bad', limited(1)], { kind: 'bad_output' }],
  ])('after %o throws %o', async (results, error) => {
    await expect(run(...results).answer).rejects.toMatchObject(error);
  });

  it.each(['too_large', 'not_configured'] as const)('does not retry %s', async (kind) => {
    const { answer, generate } = run(new LLMError(kind, ''), 'good');
    await expect(answer).rejects.toMatchObject({ kind });
    expect(generate).toHaveBeenCalledOnce();
  });
});
