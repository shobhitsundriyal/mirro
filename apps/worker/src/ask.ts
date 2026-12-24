// One question to the main model, and one more to the backup if that did not work.
import { LLMError, type LLMProvider, type LLMRequest, type Logger } from './llm';

export interface Models {
  main: string;
  backup: string;
}

/** `reason` is for the log, so it must not quote what people wrote. */
export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

export async function ask<T>(
  { provider, models, logger }: { provider: LLMProvider; models: Models; logger: Logger },
  request: Omit<LLMRequest, 'model'>,
  check: (answer: unknown) => Checked<T>,
): Promise<T> {
  const errors: LLMError[] = [];
  for (const model of [models.main, models.backup]) {
    try {
      const checked = check(await provider.generate({ ...request, model }));
      if (checked.ok) return checked.value;
      logger.warn({ model, reason: checked.reason }, 'model answer rejected');
      errors.push(new LLMError('bad_output', checked.reason));
    } catch (error) {
      if (!(error instanceof LLMError)) throw error;
      // Another model would not change these.
      if (error.kind === 'too_large' || error.kind === 'not_configured') throw error;
      logger.warn({ model, kind: error.kind }, 'model gave no answer');
      errors.push(error);
    }
  }
  // Waiting helps only if both models are rate limited, and then the shorter wait will do.
  const other = errors.findLast((error) => error.kind !== 'rate_limited');
  throw other ?? errors.sort((a, b) => a.retryAfterMs - b.retryAfterMs)[0]!;
}
