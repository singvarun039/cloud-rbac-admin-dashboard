import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dirname = path.dirname(fileURLToPath(import.meta.url));

// Smoke tests drive the real backend and database: nothing is stubbed.
// Start the stack and seed it first (see TESTING.md), then run `npm run test:e2e:smoke`.
export const API_URL = process.env.SMOKE_API_URL ?? 'http://localhost:4000';
export const BASE_URL = 'http://127.0.0.1:4174';

export default defineConfig({
  testDir: './test/Smoke',
  globalSetup: './test/Smoke/global-setup.ts',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4174',
    url: 'http://127.0.0.1:4174/login',
    reuseExistingServer: false,
    timeout: 120000,
    cwd: dirname,
    // The Vite proxy forwards /api to the real backend.
    env: { VITE_PROXY_TARGET: API_URL },
  },
  // The backend allows 10 logins per IP and email every 10 minutes. A run signs the
  // admin in twice (global setup and the logout test) and the viewer and editor once each, so the npm
  // scripts still pick one browser per run instead of running both.
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
});
