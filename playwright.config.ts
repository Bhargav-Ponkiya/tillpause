import { defineConfig, devices } from '@playwright/test';

/** Tests the built page, on a desktop and on a phone. */
export default defineConfig({
  testDir: 'test/browser',
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: 'http://localhost:4306' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 375, height: 740 } } },
  ],
  webServer: { command: 'npm run site:build && npx vite preview', url: 'http://localhost:4306', reuseExistingServer: false },
});
