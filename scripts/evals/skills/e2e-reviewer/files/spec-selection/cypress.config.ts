import { defineConfig } from 'cypress';

export default defineConfig({
  e2e: {
    baseUrl: 'http://localhost:7000',
    specPattern: 'cypress/e2e/**/*.cy.js',
    // Visual specs need the screenshot service; visual.yml runs them with --config-file cypress.visual.config.ts.
    excludeSpecPattern: ['cypress/e2e/visual/**'],
  },
});
