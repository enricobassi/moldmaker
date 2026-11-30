/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative base so the static build works on GitHub Pages under /<repo>/.
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  // three.js + R3F make one big chunk; split later (M5) if load time matters.
  build: { chunkSizeWarningLimit: 1500 },
  optimizeDeps: { exclude: ['manifold-3d'] },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    testTimeout: 30000,
  },
});
