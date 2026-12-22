import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import * as schema from './schema';

export * from './access';
export * from './schema';

export function createDb(connectionString: string) {
  const pool = new pg.Pool({ connectionString });
  // Without a listener, an error on an idle client crashes the process.
  pool.on('error', (error) => console.error('Postgres idle client error:', error.message));
  return { db: drizzle(pool, { schema }), pool };
}

export type Db = ReturnType<typeof createDb>['db'];

/** Rejects if the database cannot be reached. */
export async function pingDb(pool: pg.Pool): Promise<void> {
  await pool.query('select 1');
}
