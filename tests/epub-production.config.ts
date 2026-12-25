import { defineConfig } from '@playwright/test';

if (!process.env.MALO_PRODUCTION_APP) throw new Error('Set MALO_PRODUCTION_APP to an actual Vite production app directory.');

export default defineConfig({
  testDir: '.', testMatch: 'epub-production.spec.ts',
  outputDir: '../work/w-validation/production-test-results', timeout: 45000, workers: 1,
  use: { baseURL: 'http://127.0.0.1:4315', channel: 'msedge', viewport: { width: 1280, height: 900 }, screenshot: 'only-on-failure' },
  reporter: [['line'], ['json', { outputFile: '../work/w-validation/production-results.json' }]],
});
