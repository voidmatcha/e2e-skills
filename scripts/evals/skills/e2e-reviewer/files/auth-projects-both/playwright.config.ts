import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'signed-in',
      testMatch: /(settings|reports)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], storageState: '.auth/user.json' },
      dependencies: ['setup'],
    },
    {
      name: 'anonymous',
      testMatch: /(signup|reports)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
