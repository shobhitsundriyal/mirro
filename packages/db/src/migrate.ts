import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '@mirro/shared/env';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { z } from 'zod';

import { createDb } from './index';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const env = loadEnv(z.object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }) }));
const { db, pool } = createDb(env.DATABASE_URL);

try {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  console.log('Migrations applied.');
} catch (error) {
  console.error('Migration failed:', error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
