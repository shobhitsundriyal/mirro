// The internal HTTP API used by apps/api and apps/worker.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  accessChangedRequestSchema,
  aiEditRequestSchema,
  aiJobChangedRequestSchema,
  applyRequestSchema,
  commentsChangedRequestSchema,
  InvalidObjectError,
  saveVersionRequestSchema,
  type AiEditRequest,
  type AiEditResponse,
  type AiJob,
  type ApplyRequest,
  type ApplyResponse,
  type BoardObject,
  type SaveVersionRequest,
  type SaveVersionResponse,
} from '@mirro/shared';
import type { Logger } from 'pino';
import { z } from 'zod';

const MAX_BODY_BYTES = 5 * 1024 * 1024;

type Issues = { path: PropertyKey[]; message: string }[];

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues?: Issues,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const boardNotFound = () => new HttpError(404, 'not_found', 'Board not found');

export interface InternalService {
  apply(boardId: string, request: ApplyRequest): Promise<ApplyResponse['results']>;
  objects(boardId: string): Promise<BoardObject[]>;
  saveVersion(boardId: string, request: SaveVersionRequest): Promise<SaveVersionResponse>;
  commentsChanged(boardId: string, notifyUserIds: string[]): Promise<void>;
  applyAiEdit(boardId: string, edit: AiEditRequest): Promise<AiEditResponse>;
  aiJobChanged(boardId: string, job: AiJob): Promise<void>;
  accessChanged(userId: string): Promise<void>;
  closeBoard(boardId: string): Promise<void>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const tooLarge = new HttpError(413, 'payload_too_large', 'Request body is too large');
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      // Keep draining, so that the client can finish sending and read the 413.
      if (size > MAX_BODY_BYTES) chunks.length = 0;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) reject(tooLarge);
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
    req.on('close', () => {
      if (!req.complete) reject(new HttpError(400, 'bad_request', 'Request aborted'));
    });
  });
}

async function readJson<S extends z.ZodType>(
  req: IncomingMessage,
  schema: S,
): Promise<z.output<S>> {
  const text = await readBody(req);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body is not valid JSON');
  }
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  throw new HttpError(400, 'validation_error', 'Invalid request body', result.error.issues);
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
}

const boardIdSchema = z.uuid();

export function createInternalHandler(options: {
  secret: string;
  service: InternalService;
  logger: Logger;
}): (req: IncomingMessage, res: ServerResponse) => void {
  const { service, logger } = options;
  const expected = sha256(`Bearer ${options.secret}`);

  async function route(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    // Hashing first gives timingSafeEqual two inputs of equal length.
    if (!timingSafeEqual(sha256(req.headers.authorization ?? ''), expected)) {
      throw new HttpError(401, 'unauthorized', 'Unauthorized');
    }

    if (req.method === 'POST' && path === '/internal/access-changed') {
      const { userId } = await readJson(req, accessChangedRequestSchema);
      await service.accessChanged(userId.toLowerCase());
      return send(res, 204);
    }

    const [, rawId, action] = /^\/internal\/boards\/([^/]+)\/([a-z]+)$/.exec(path) ?? [];
    const route = `${req.method} ${action}`;
    const routes = [
      'POST apply',
      'GET objects',
      'POST versions',
      'POST comments',
      'POST aiedits',
      'POST aijobs',
      'POST close',
    ];
    if (!routes.includes(route)) {
      throw new HttpError(404, 'not_found', 'Not found');
    }
    // Lower case, because the id is also the name of the in-memory document.
    const id = boardIdSchema.safeParse(rawId?.toLowerCase());
    if (!id.success) throw boardNotFound();

    if (route === 'POST apply') {
      const body = await readJson(req, applyRequestSchema);
      return send(res, 200, { results: await service.apply(id.data, body) });
    }
    if (route === 'GET objects') {
      return send(res, 200, { objects: await service.objects(id.data) });
    }
    if (route === 'POST versions') {
      const body = await readJson(req, saveVersionRequestSchema);
      return send(res, 201, await service.saveVersion(id.data, body));
    }
    if (route === 'POST comments') {
      const { notifyUserIds } = await readJson(req, commentsChangedRequestSchema);
      await service.commentsChanged(id.data, notifyUserIds);
      return send(res, 204);
    }
    if (route === 'POST aiedits') {
      const body = await readJson(req, aiEditRequestSchema);
      return send(res, 200, await service.applyAiEdit(id.data, body));
    }
    if (route === 'POST aijobs') {
      const { job } = await readJson(req, aiJobChangedRequestSchema);
      await service.aiJobChanged(id.data, job);
      return send(res, 204);
    }
    await service.closeBoard(id.data);
    send(res, 204);
  }

  function fail(res: ServerResponse, path: string, error: unknown): void {
    let known = error instanceof HttpError ? error : null;
    if (error instanceof InvalidObjectError) {
      known = new HttpError(400, 'invalid_object', 'Invalid object', error.issues);
    }
    if (!known) logger.error({ err: error, path }, 'internal request failed');
    const { status, code, message, issues } =
      known ?? new HttpError(500, 'internal_error', 'Internal error');
    send(res, status, {
      error: {
        code,
        message,
        ...(issues && {
          issues: issues.map((issue) => ({
            path: issue.path.map((key) => (typeof key === 'number' ? key : String(key))),
            message: issue.message,
          })),
        }),
      },
    });
  }

  return (req, res) => {
    const path = req.url?.split('?')[0] ?? '';
    route(req, res, path)
      .catch((error: unknown) => fail(res, path, error))
      .catch((error: unknown) => {
        logger.error({ err: error, path }, 'could not send response');
        res.destroy();
      });
  };
}
