import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'signed-in',
      testMatch: /settings\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], storageState: '.auth/user.json' },
      dependencies: ['setup'],
    },
    {
      name: 'anonymous',
      testMatch: /(signup|billing)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
