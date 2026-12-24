// End-to-end tests in real browsers, against a local stack or, with E2E_BASE_URL, a deployed one.
import { defineConfig, devices } from '@playwright/test';

import { settings } from './settings';
import { servers } from './stack/servers';

const SIX = 'six-browsers.spec.ts';
const TIMING = 'big-board.spec.ts';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: settings.ci,
  workers: settings.ci ? 2 : 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: settings.webUrl,
    trace: 'retain-on-failure',
  },
  // The heavy test and the timed one each get the machine to themselves, one after the other.
  // Playwright skips them if an earlier project fails; --no-deps runs one alone.
  projects: [
    { name: 'main', testIgnore: [SIX, TIMING] },
    { name: 'six-browsers', testMatch: SIX, dependencies: ['main'] },
    { name: 'timing', testMatch: TIMING, dependencies: ['six-browsers'] },
  ],
  webServer: settings.remote ? [] : servers,
});
