// Creates and migrates the `mirro_test` database once, before any test file runs.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDb } from '@mirro/db';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string;
  }
}

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default async function setup(project: TestProject): Promise<void> {
  const rootEnv = path('../.env');
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

  const devUrl = process.env.DATABASE_URL ?? 'postgres://mirro:mirro@localhost:5433/mirro';
  const testUrl = new URL(devUrl);
  testUrl.pathname = '/mirro_test';
  const name = testUrl.pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error(`Refusing to run against database "${name}"`);

  // The dev database is only ever used for this one statement.
  const admin = new pg.Client({ connectionString: devUrl });
  await admin.connect();
  try {
    const found = await admin.query('select 1 from pg_database where datname = $1', [name]);
    if (found.rowCount === 0) await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }

  const { db, pool } = createDb(testUrl.href);
  try {
    await migrate(db, { migrationsFolder: path('../packages/db/drizzle') });
  } finally {
    await pool.end();
  }

  project.provide('databaseUrl', testUrl.href);
}
