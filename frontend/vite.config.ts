import { configDefaults, defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function isPollingEnabled() {
  // Vite uses chokidar internally; enabling polling is often required for
  // Windows bind mounts. We only enable polling when explicitly requested.
  return process.env.CHOKIDAR_USEPOLLING === 'true' || process.env.WATCHPACK_POLLING === 'true';
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        // Keep rarely-changing framework code in its own long-cacheable chunk.
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
            },
            {
              name: 'ui-vendor',
              test: /[\\/]node_modules[\\/](@radix-ui|@floating-ui|lucide-react|sonner|vaul)[\\/]/,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './test/setup.ts',
    // Playwright specs are run by `npm run test:e2e` and `npm run test:e2e:smoke`, not Vitest.
    exclude: [...configDefaults.exclude, 'test/E2E/**', 'test/Smoke/**'],
    pool: 'threads',
    fileParallelism: false,
    maxWorkers: 1,
  },
  server: {
    host: true,
    watch: isPollingEnabled()
      ? {
          usePolling: true,
          interval: 1000,
        }
      : undefined,
    proxy: {
      // Backend mounts routes under /api (see backend/src/app.ts)
      '/api': {
        target: process.env.VITE_PROXY_TARGET ?? 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
});
