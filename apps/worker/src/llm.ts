// What the worker needs from a language model, whoever provides it.

export interface LLMRequest {
  model: string;
  system: string;
  user: string;
  /** Names the answer's schema. */
  name: string;
  /** JSON schema of the answer. */
  schema: Record<string, unknown>;
  maxTokens: number;
  signal?: AbortSignal;
}

export interface LLMProvider {
  /** The parsed JSON answer, not yet checked. Throws LLMError. */
  generate(request: LLMRequest): Promise<unknown>;
}

export type LLMErrorKind =
  'rate_limited' | 'too_large' | 'not_configured' | 'failed' | 'bad_output';

export class LLMError extends Error {
  constructor(
    readonly kind: LLMErrorKind,
    message: string,
    /** Set when rate limited. */
    readonly retryAfterMs = 0,
  ) {
    super(message);
    this.name = 'LLMError';
  }
}

/** The parts of a pino logger that the worker uses. */
export interface Logger {
  info(details: object, message: string): void;
  warn(details: object, message: string): void;
  error(details: object, message: string): void;
}
