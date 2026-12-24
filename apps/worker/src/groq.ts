// Note text, the key and response bodies never go into logs or errors.
import { z } from 'zod';

import { LLMError, type LLMProvider, type LLMRequest, type Logger } from './llm';

const TIMEOUT_MS = 60_000;
const DEFAULT_RETRY_AFTER_MS = 30_000;

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullish() }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      total_tokens: z.number().optional(),
    })
    .nullish(),
});

function retryAfterMs(header: string | null): number {
  const seconds = header ? Number(header) : NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : DEFAULT_RETRY_AFTER_MS;
}

function parseJson(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

export interface GroqOptions {
  apiKey: string | undefined;
  baseUrl: string;
  logger: Logger;
  timeoutMs?: number;
}

export function createGroqProvider(options: GroqOptions): LLMProvider {
  const { apiKey, logger, timeoutMs = TIMEOUT_MS } = options;
  const url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  async function send(request: LLMRequest, signal: AbortSignal) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: request.model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: { name: request.name, strict: true, schema: request.schema },
          },
          reasoning_effort: 'low',
          include_reasoning: false,
          temperature: 0.2,
          max_completion_tokens: request.maxTokens,
        }),
        signal,
      });
      return { response, text: await response.text() };
    } catch {
      return null;
    }
  }

  return {
    async generate(request) {
      if (!apiKey) throw new LLMError('not_configured', 'No API key is set');
      const started = Date.now();
      const timeout = AbortSignal.timeout(timeoutMs);
      const sent = await send(
        request,
        request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
      );
      const log = {
        model: request.model,
        status: sent?.response.status ?? null,
        durationMs: Date.now() - started,
      };

      if (!sent?.response.ok) {
        logger.warn(log, 'model request failed');
        if (log.status === 429) {
          const wait = retryAfterMs(sent!.response.headers.get('retry-after'));
          throw new LLMError('rate_limited', 'Rate limited', wait);
        }
        if (log.status === 413) throw new LLMError('too_large', 'The request is too large');
        throw new LLMError('failed', log.status ? `Answered ${log.status}` : 'Unreachable');
      }

      const envelope = responseSchema.safeParse(parseJson(sent.text)?.value);
      if (!envelope.success) {
        logger.warn(log, 'model sent an unexpected response');
        throw new LLMError('failed', 'Unexpected response');
      }
      logger.info({ ...log, usage: envelope.data.usage }, 'model answered');

      const { message, finish_reason: finishReason } = envelope.data.choices[0]!;
      if (finishReason === 'length') throw new LLMError('bad_output', 'The answer was cut off');
      const answer = parseJson(message.content ?? '');
      if (!answer) throw new LLMError('bad_output', 'The answer is not JSON');
      return answer.value;
    },
  };
}
