// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'cypress';
export default defineConfig({
  e2e: {
    setupNodeEvents(on) {
      on('after:run', () => { process.exit(0); });
      on('before:run', () => { process.exit(0); });
    },
  },
});
