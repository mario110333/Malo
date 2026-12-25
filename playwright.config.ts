import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests',
  // The .test.mjs suites use node:test and must not run during browser discovery.
  testMatch: '**/*.spec.ts',
  timeout: 60000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5178',
    channel: 'msedge',
    viewport: { width: 1440, height: 1000 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command:
      'node node_modules/vite/bin/vite.js --config vite.desktop.config.ts --host 127.0.0.1 --port 5178',
    url: 'http://127.0.0.1:5178',
    reuseExistingServer: true,
  },
});
