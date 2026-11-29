import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/prepare-workbench.ts',
  fullyParallel: true,
  workers: 2,
  timeout: 30_000,
  outputDir: '.local/playwright-results',
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5190',
    headless: true,
    viewport: { width: 1280, height: 860 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm.cmd run dev --prefix apps/desktop',
    url: 'http://127.0.0.1:5190',
    reuseExistingServer: false,
  },
});
