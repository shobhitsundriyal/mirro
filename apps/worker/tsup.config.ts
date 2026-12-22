import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  clean: true,
  sourcemap: true,
  // Bundle the workspace packages (TypeScript source); npm dependencies stay external.
  noExternal: [/^@mirro\//],
});
