// The local stack as Playwright starts it, in this order, and stops it at the end of the run.
import { randomBytes } from 'node:crypto';
import type { PlaywrightTestConfig } from '@playwright/test';

import { PORTS, settings } from '../settings';
import { FAKE_KEY } from './groq-contract';

type Server = Extract<NonNullable<PlaywrightTestConfig['webServer']>, unknown[]>[number];

const jwtSecret = randomBytes(32).toString('hex');
const internalSecret = randomBytes(32).toString('hex');

// Every variable the services read is set here: none of them loads a .env file, and Playwright
// lets these win over the shell's.
const shared = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'warn',
  DATABASE_URL: settings.databaseUrl,
  INTERNAL_SECRET: internalSecret,
};
const syncInternalUrl = `http://127.0.0.1:${PORTS.sync}`;

const service = (name: string, server: Partial<Server>): Server => ({
  name,
  command: 'node dist/index.js',
  cwd: `../apps/${name}`,
  reuseExistingServer: false,
  ...server,
});

export const servers: Server[] = [
  {
    name: 'prepare and fake Groq',
    command: 'tsx stack/fake-groq.ts',
    url: `http://127.0.0.1:${PORTS.groq}/health`,
    reuseExistingServer: false,
    // The builds come first.
    timeout: 180_000,
  },
  service('api', {
    url: `http://127.0.0.1:${PORTS.api}/health`,
    env: {
      ...shared,
      API_PORT: String(PORTS.api),
      WEB_ORIGIN: settings.webUrl,
      REDIS_URL: settings.redisUrl,
      JWT_SECRET: jwtSecret,
      SYNC_INTERNAL_URL: syncInternalUrl,
      EVAL_HOOKS: '1',
      TRUST_PROXY: '0',
    },
  }),
  service('sync', {
    url: `http://127.0.0.1:${PORTS.sync}/health`,
    env: { ...shared, SYNC_PORT: String(PORTS.sync), JWT_SECRET: jwtSecret },
  }),
  service('worker', {
    wait: { stdout: /worker ready/ },
    env: {
      ...shared,
      LOG_LEVEL: 'info',
      REDIS_URL: settings.redisUrl,
      SYNC_INTERNAL_URL: syncInternalUrl,
      GROQ_API_KEY: FAKE_KEY,
      GROQ_BASE_URL: `http://127.0.0.1:${PORTS.groq}/openai/v1`,
      AI_MODEL: 'fake-main',
      AI_BACKUP_MODEL: 'fake-backup',
    },
  }),
  {
    name: 'web',
    command: `pnpm --filter @mirro/web exec vite preview --outDir ../../e2e/.build/web --port ${PORTS.web} --strictPort`,
    url: settings.webUrl,
    // Or Vite takes NODE_ENV from the root .env, and complains.
    env: { NODE_ENV: 'production' },
    reuseExistingServer: false,
  },
];
