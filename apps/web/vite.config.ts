import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Read the shared .env at the repo root (only VITE_* variables reach the browser).
  envDir: '../../',
  server: {
    port: 5173,
    strictPort: true,
  },
});
