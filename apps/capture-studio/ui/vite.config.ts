import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [react()],
  base: './',
  // Keep the dynamically imported Zstd backend out of the initial decoder worker.
  worker: { format: 'es' },
  resolve: {
    alias: {
      '@clickvideo/cvcap': resolve(import.meta.dirname, '../../../packages/cvcap/browser.js'),
    },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 1420,
  },
});
