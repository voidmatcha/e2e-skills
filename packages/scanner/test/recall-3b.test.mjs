// SPDX-License-Identifier: Apache-2.0
// Recall extensions for P0 shapes the scanner already detects in one spelling.
import test from 'node:test';
import { scan, pw, expectRows } from './recall-harness.mjs';

test('#3b: test-scoped fail handlers, const event names and once; rethrowing handlers are exempt', t => {
  const spec = "const UNCAUGHT = 'uncaught:exception';\ndescribe('s', () => {\n  it('t', () => {\n" +
    "    cy.on('fail', (error) => { // TP\n      console.log('test failed', error.message);\n    });\n    cy.on(UNCAUGHT, () => false); // TP\n" +
    "    Cypress.once('uncaught:exception', () => false); // TP\n    cy.on('uncaught:exception', (err) => { // TP\n      expect(err).to.exist;\n      return false;\n    });\n" +
    "    cy.on('uncaught:exception', (err) => { // FP\n      if (err.message.includes('ResizeObserver loop')) return false;\n      throw err;\n    });\n" +
    "    cy.on('uncaught:exception', (err) => { // FP\n      console.error('application error', err);\n      throw err;\n    });\n" +
    "    cy.on('fail', (error, runnable) => { // FP\n      console.log(runnable.title, error.message);\n      throw error;\n    });\n" +
    "    cy.on('window:confirm', () => false); // FP\n    cy.on('uncaught:exception', (err) => { // TP\n      if (err.message.includes('a') || true) return false;\n      throw err;\n    });\n  });\n});\n";
  const { p0 } = scan(t, { 'cypress.config.js': 'module.exports = {};', 'cypress/e2e/a.cy.js': spec });
  expectRows(p0('a.cy.js'), spec, '#3b');
});
