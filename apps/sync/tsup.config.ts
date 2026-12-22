import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  clean: true,
  sourcemap: true,
  // Bundle the workspace packages (TypeScript source). Their npm dependencies (pg, drizzle-orm)
  // must also be listed in this package.json, or tsup bundles them and pg breaks under ESM.
  noExternal: [/^@mirro\//],
});
