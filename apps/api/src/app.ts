import cors from '@fastify/cors';
import Fastify, { type FastifyServerOptions } from 'fastify';

export const HEALTH_CHECK_TIMEOUT_MS = 2000;

export interface HealthChecks {
  db: () => Promise<unknown>;
  redis: () => Promise<unknown>;
}

export interface AppDeps {
  checks: HealthChecks;
  corsOrigin: string;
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

/** Builds the Fastify app without listening, so tests can call inject(). */
export function buildApp(deps: AppDeps) {
  const app = Fastify({ logger: deps.logger ?? false });

  app.register(cors, { origin: deps.corsOrigin });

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
