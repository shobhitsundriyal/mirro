import { DrizzleQueryError } from 'drizzle-orm';
import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import type { ErrorResponse } from '@mirro/shared';
import { SyncError } from '@mirro/shared/sync-client';

type Issues = ErrorResponse['error']['issues'];

const CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
  500: 'internal_error',
  502: 'sync_error',
  503: 'sync_unavailable',
};

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly issues?: Issues,
    /** When the status alone would give the wrong code. */
    readonly code?: string,
  ) {
    super(message);
  }
}

function body(
  status: number,
  message: string,
  issues?: Issues,
  code = CODES[status] ?? 'error',
): ErrorResponse {
  return { error: { code, message, ...(issues && { issues }) } };
}

/**
 * What is safe to log. Drizzle puts the query parameters (password hashes, share tokens) into its
 * message and stack, and pg puts row values into `detail`, so neither is passed through whole.
 */
export function safeError(error: unknown) {
  const source = error instanceof DrizzleQueryError ? error.cause : error;
  if (!(source instanceof Error)) return { message: 'Unknown error' };
  const { message, stack, cause } = source;
  const code = 'code' in source ? source.code : undefined;
  return { message, stack, code, cause: cause instanceof Error ? cause.message : undefined };
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) => reply.code(404).send(body(404, 'Route not found')));

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const issues = error.validation.map((issue) => ({
        path: [error.validationContext ?? 'body', ...issue.instancePath.split('/').filter(Boolean)],
        message: issue.message ?? 'Invalid value',
      }));
      return reply.code(400).send(body(400, 'Invalid request', issues));
    }

    if (error instanceof HttpError) {
      const { statusCode, message, issues, code } = error;
      return reply.code(statusCode).send(body(statusCode, message, issues, code));
    }

    if (error instanceof SyncError) {
      // Sync's verdicts on the caller's input pass through; everything else is our failure.
      if (error.status === 400) {
        return reply.code(400).send(body(400, error.message, error.issues));
      }
      if (error.status === 404) return reply.code(404).send(body(404, 'Board not found'));
      request.log.error({ error: safeError(error) }, 'sync request failed');
      const status = error.status === null ? 503 : 502;
      return reply.code(status).send(body(status, 'Board service is unavailable'));
    }

    // Fastify and its plugins: bad JSON, body too large, rate limit.
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      return reply.code(status).send(body(status, error.message));
    }

    request.log.error({ error: safeError(error) }, 'request failed');
    return reply.code(500).send(body(500, 'Internal server error'));
  });
}
