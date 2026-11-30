import cypress from 'eslint-plugin-cypress';
import mocha from 'eslint-plugin-mocha';

export default [
  { ...cypress.configs.recommended, files: ['cypress/**/*.cy.js'] },
  {
    files: ['cypress/**/*.cy.js'],
    plugins: { mocha },
    rules: {
      'mocha/no-exclusive-tests': 'error',
    },
  },
];
