// Where the suite runs, read once from the environment. Nothing here comes from the root .env.
import { z } from 'zod';

const parsed = z
  .object({
    CI: z.string().optional(),
    /** Set to test a deployed site instead of a local stack. */
    E2E_BASE_URL: z
      .url()
      .transform((url) => url.replace(/\/+$/, ''))
      .optional(),
    E2E_REMOTE_AI: z.string().optional(),
    E2E_LOAD_BUDGET_MS: z.coerce.number().positive().default(2000),
    // The servers to make the e2e database and queue on, by default those of docker-compose.yml.
    DATABASE_URL: z.url().default('postgres://mirro:mirro@localhost:5433/mirro'),
    REDIS_URL: z.url().default('redis://localhost:6380'),
  })
  .safeParse(process.env);

if (!parsed.success) throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
const env = parsed.data;

export const PORTS = { web: 5273, api: 4100, sync: 4101, groq: 4199 };

const remote = env.E2E_BASE_URL;
const webUrl = remote ?? `http://localhost:${PORTS.web}`;

/** The same server with another database, so that the dev one is never used. */
const withPath = (url: string, path: string) => {
  const result = new URL(url);
  result.pathname = path;
  return result.href;
};

export const settings = {
  ci: Boolean(env.CI),
  remote: remote !== undefined,
  remoteAi: env.E2E_REMOTE_AI === '1',
  loadBudgetMs: env.E2E_LOAD_BUDGET_MS,
  webUrl,
  apiUrl: remote ?? `http://localhost:${PORTS.api}`,
  // As deploy/compose.yml builds the web app for one domain.
  syncUrl: remote ? `${remote.replace(/^http/, 'ws')}/sync` : `ws://localhost:${PORTS.sync}`,
  adminDatabaseUrl: env.DATABASE_URL,
  databaseUrl: withPath(env.DATABASE_URL, '/mirro_e2e'),
  // Redis database 1: the dev worker, on database 0, cannot take an e2e job, nor the reverse.
  redisUrl: withPath(env.REDIS_URL, '/1'),
};
