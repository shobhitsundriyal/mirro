import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

// Relative to the package directory, where the db:* scripts run.
if (existsSync('../../.env')) process.loadEnvFile('../../.env');

const url = process.env['DATABASE_URL'];

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './drizzle',
  // Left out when unset so that `generate` needs no database.
  ...(url ? { dbCredentials: { url } } : {}),
});
