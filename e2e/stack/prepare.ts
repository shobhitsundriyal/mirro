// What has to happen before the services start: free ports, fresh builds, database and queue.
import { execFileSync } from 'node:child_process';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createDb } from '@mirro/db';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Redis } from 'ioredis';
import pg from 'pg';

import { PORTS, settings } from '../settings';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

const taken = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ port, host: 'localhost' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

function build(): void {
  const run = (args: string[], env: Record<string, string> = {}) =>
    execFileSync('pnpm', args, {
      cwd: path('../..'),
      env: { ...process.env, ...env },
      // Quiet unless it fails.
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  const services = ['@mirro/api', '@mirro/sync', '@mirro/worker'];
  run([...services.flatMap((name) => ['--filter', name]), 'build']);
  // Its own folder, so that apps/web/dist is left alone. These variables win over any .env.
  run(
    [
      '--filter',
      '@mirro/web',
      'exec',
      'vite',
      'build',
      '--outDir',
      path('../.build/web'),
      '--emptyOutDir',
    ],
    { NODE_ENV: 'production', VITE_API_URL: settings.apiUrl, VITE_SYNC_URL: settings.syncUrl },
  );
}

async function createDatabase(): Promise<void> {
  const name = new URL(settings.databaseUrl).pathname.slice(1);
  if (!name.endsWith('_e2e')) throw new Error(`Refusing to run against database "${name}"`);

  // The dev database is only ever used for this one statement.
  const admin = new pg.Client({ connectionString: settings.adminDatabaseUrl });
  await admin.connect();
  try {
    const found = await admin.query('select 1 from pg_database where datname = $1', [name]);
    if (found.rowCount === 0) await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }

  const { db, pool } = createDb(settings.databaseUrl);
  try {
    await migrate(db, { migrationsFolder: path('../../packages/db/drizzle') });
  } finally {
    await pool.end();
  }
}

/** Jobs and rate limits left by an earlier run, which was stopped without warning. */
async function emptyQueue(): Promise<void> {
  const redis = new Redis(settings.redisUrl);
  try {
    const keys = await redis.keys('bull:ai:*');
    if (keys.length > 0) await redis.del(...keys);
  } finally {
    redis.disconnect();
  }
}

export async function prepare(): Promise<void> {
  for (const port of Object.values(PORTS)) {
    if (await taken(port)) throw new Error(`Port ${port} is taken. The e2e stack needs it.`);
  }
  build();
  await createDatabase();
  await emptyQueue();
}
