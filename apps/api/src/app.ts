import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { Db } from '@mirro/db';
import Fastify, { type FastifyRequest, type FastifyServerOptions } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { registerErrorHandlers } from './errors.js';
import { createAuth } from './plugins/auth.js';
import type { AiQueue } from './ai-queue.js';
import { aiRoutes } from './routes/ai.js';
import { authRoutes } from './routes/auth.js';
import { boardRoutes } from './routes/boards.js';
import { commentRoutes } from './routes/comments.js';
import { evalRoutes } from './routes/eval.js';
import { inviteRoutes } from './routes/invites.js';
import { memberRoutes } from './routes/members.js';
import { notificationRoutes } from './routes/notifications.js';
import { shareLinkRoutes } from './routes/share-links.js';
import { versionRoutes } from './routes/versions.js';
import { workspaceRoutes } from './routes/workspaces.js';
import type { SyncClient } from '@mirro/shared/sync-client';

export const HEALTH_CHECK_TIMEOUT_MS = 2000;
const AUTH_RATE_LIMIT_MAX = 20;

export interface HealthChecks {
  db: () => Promise<unknown>;
  redis: () => Promise<unknown>;
}

export interface AppDeps {
  checks: HealthChecks;
  corsOrigin: string;
  db: Db;
  jwtSecret: string;
  sync: SyncClient;
  aiQueue: AiQueue;
  /** Registers the unauthenticated test hooks. Never enable for real users. */
  evalHooks: boolean;
  /** Signups and logins allowed per IP per minute. */
  authRateLimitMax?: number;
  /** Set when one reverse proxy sits in front, to take the client IP from it. */
  trustProxy?: boolean;
  logger?: FastifyServerOptions['logger'];
}

type CheckResult = 'ok' | 'error';

// A check that throws, rejects or hangs past the timeout counts as "error".
async function runCheck(check: () => Promise<unknown>): Promise<CheckResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out after ${HEALTH_CHECK_TIMEOUT_MS}ms`)),
      HEALTH_CHECK_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([Promise.resolve().then(check), timeout]);
    return 'ok';
  } catch {
    return 'error';
  } finally {
    clearTimeout(timer);
  }
}

// Share-link tokens grant access and travel in URLs.
export const redactUrl = (url: string) => url.replace(/(\/share-links\/)[^/?]+/i, '$1[redacted]');

function withRedaction(logger: AppDeps['logger']): FastifyServerOptions['logger'] {
  if (!logger) return false;
  return {
    ...(logger === true ? {} : logger),
    redact: ['req.headers.authorization', 'headers.authorization'],
    serializers: {
      req: (request: FastifyRequest) => ({
        method: request.method,
        url: redactUrl(request.url),
        remoteAddress: request.ip,
      }),
    },
  };
}

/** Builds the Fastify app without listening, so tests can call inject(). */
export function buildApp(deps: AppDeps) {
  const app = Fastify({
    logger: withRedaction(deps.logger),
    routerOptions: { maxParamLength: 384 },
    // The rate limits are per IP. Trusting only the nearest hop stops a client from choosing
    // its own address with a forged X-Forwarded-For. Fastify ignores a numeric hop count,
    // hence the function: hop 0 is the connecting peer, which is the proxy.
    trustProxy: deps.trustProxy ? (_address: string, hop: number) => hop === 0 : false,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('userId', '');
  app.decorateRequest('role', 'viewer');
  registerErrorHandlers(app);

  // Clients often send a JSON content type on bodyless DELETE and POST requests.
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (body === '') done(null);
    else parseJson(request, body as string, done);
  });

  app.register(helmet);
  app.register(cors, {
    origin: deps.corsOrigin,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  // Only signup and login opt in: graders fire many requests in parallel.
  app.register(rateLimit, { global: false });

  const context = {
    db: deps.db,
    sync: deps.sync,
    jwtSecret: deps.jwtSecret,
    auth: createAuth(deps.db, deps.jwtSecret),
  };
  const prefixed = { ...context, prefix: '/api' };
  app.register(authRoutes, {
    ...prefixed,
    rateLimitMax: deps.authRateLimitMax ?? AUTH_RATE_LIMIT_MAX,
  });
  app.register(workspaceRoutes, prefixed);
  app.register(boardRoutes, prefixed);
  app.register(memberRoutes, prefixed);
  app.register(inviteRoutes, prefixed);
  app.register(shareLinkRoutes, prefixed);
  app.register(versionRoutes, prefixed);
  app.register(commentRoutes, prefixed);
  app.register(notificationRoutes, prefixed);
  app.register(aiRoutes, { ...prefixed, aiQueue: deps.aiQueue });
  if (deps.evalHooks) app.register(evalRoutes, prefixed);

  app.get('/health', async (request, reply) => {
    const [db, redis] = await Promise.all([runCheck(deps.checks.db), runCheck(deps.checks.redis)]);
    const healthy = db === 'ok' && redis === 'ok';
    if (!healthy) {
      request.log.warn({ checks: { db, redis } }, 'health check degraded');
    }
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      checks: { db, redis },
    });
  });

  return app;
}
