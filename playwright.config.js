import { defineConfig, devices } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = process.env.GITKIT_E2E_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'gitkit-e2e-home-'));
process.env.GITKIT_E2E_HOME = home;
const PORT = 7431;

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60_000,
  expect: { timeout: 8_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // Chromium runs by default. Firefox and WebKit (Safari engine): npx playwright test --project=firefox --project=webkit
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: `node bin/gitkit.js --port ${PORT}`,
    url: `http://localhost:${PORT}/`,
    env: { GITKIT_HOME: home },
    reuseExistingServer: false,
  },
});
