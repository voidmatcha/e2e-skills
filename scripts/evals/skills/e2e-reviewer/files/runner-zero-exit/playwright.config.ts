// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from '@playwright/test';
export default defineConfig({
  globalSetup: ['./setup.ts'],
  globalTeardown: ['./teardown.ts', './safe-teardown.ts'],
});
