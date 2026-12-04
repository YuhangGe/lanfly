import tailwindcss from '@tailwindcss/vite';
import { jingeVitePlugin } from 'jinge-compiler';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const srcDir = fileURLToPath(new URL('./src', import.meta.url));
const commonEntry = fileURLToPath(new URL('../common/src/index.ts', import.meta.url));

export default defineConfig({
  plugins: [jingeVitePlugin({ intl: { dropDefaultText: false } }), tailwindcss()],
  resolve: {
    alias: {
      '@': srcDir,
      '@lanfly/common': commonEntry,
    },
    dedupe: ['jinge'],
  },
  server: {
    host: '127.0.0.1',
    port: 8080,
    strictPort: true,
    proxy: {
      '/events': 'http://127.0.0.1:8087',
      '/api': 'http://127.0.0.1:8087',
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
