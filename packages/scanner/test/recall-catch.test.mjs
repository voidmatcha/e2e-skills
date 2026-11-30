// SPDX-License-Identifier: Apache-2.0
// Recall extensions for P0 shapes the scanner already detects in one spelling.
import test from 'node:test';
import { scan, pw, expectRows } from './recall-harness.mjs';

test('#3: rejection handlers, named handlers, swallowing wrappers and helpers, settled assertions', t => {
  const helper = "export async function attempt(fn: () => Promise<unknown>) {\n  try {\n    await fn();\n  } catch (error) { // TP\n" +
    "    console.warn('check did not pass', error);\n  }\n}\nexport const quiet = (pending: Promise<unknown>) => pending.catch(() => undefined); // TP\n" +
    "export async function withContext(label: string, fn: () => Promise<unknown>) {\n  try {\n    await fn();\n  } catch (error) { // FP\n" +
    '    console.error(label, error);\n    throw error;\n  }\n}\n';
  const spec = pw + "import { attempt, quiet, withContext } from './helpers';\nconst ignoreFailure = () => {};\n" +
    "test('a', async ({ page }) => {\n  const el = page.getByTestId('status');\n" +
    '  await expect(el).toHaveURL(/x/).catch(ignoreFailure); // TP\n  await expect(el).toBeVisible().then(undefined, () => undefined); // TP\n' +
    "  await attempt(() => expect(el).toBeVisible());\n  await quiet(expect(el).toBeVisible());\n" +
    "  await Promise.allSettled([expect(el).toContainText('a')]); // TP\n  try {\n    await expect(el).toContainText('a');\n" +
    "  } catch (error) { // TP\n    console.log('assertion skipped', error);\n  }\n  try {\n    await expect(el).toContainText('b');\n" +
    "  } catch (error) { // FP\n    console.error('failed', error);\n    throw error;\n  }\n" +
    "  await expect(el).toBeVisible().catch((error) => { throw new Error('x' + String(error)); }); // FP\n" +
    "  await withContext('final', () => expect(el).toBeVisible());\n  await Promise.all([expect(el).toBeVisible()]); // FP\n" +
    "  await expect(el).toBeVisible().then(() => undefined, (error) => { throw error; }); // FP\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/helpers.ts': helper });
  expectRows(p0('a.spec.ts'), spec, '#3');
  expectRows(p0('helpers.ts'), helper, '#3');
});

test('#3 Cypress: try/catch around a Chai assertion in a command callback and swallowing wrappers', t => {
  const spec = "const softExpect = (fn) => {\n  try {\n    fn();\n  } catch (e) { // TP\n    Cypress.log({ name: 'soft', message: String(e) });\n  }\n};\n" +
    "const loggedExpect = (fn) => {\n  try {\n    fn();\n  } catch (e) { // FP\n    Cypress.log({ name: 'check', message: String(e) });\n    throw e;\n  }\n};\n" +
    "describe('s', () => {\n  it('t', () => {\n    cy.get('.a').then(($el) => {\n      try {\n        expect($el.text().trim()).to.not.equal('');\n" +
    "      } catch (e) { // TP\n        // ignore\n      }\n    });\n    cy.get('.a').then(($el) => {\n      try {\n" +
    "        assert.isTrue($el.is(':visible'), 'element is visible');\n      } catch (_) {} // TP\n    });\n" +
    "    cy.get('.a').then(($el) => softExpect(() => expect($el).to.be.visible));\n    cy.get('.a').then(($el) => loggedExpect(() => expect($el).to.be.visible));\n" +
    "    cy.get('.a').then(($el) => {\n      try {\n        cy.wrap($el).should('be.visible');\n      } catch (e) {} // FP\n    });\n  });\n});\n";
  const { p0 } = scan(t, { 'cypress.config.js': 'module.exports = {};', 'cypress/e2e/a.cy.js': spec });
  expectRows(p0('a.cy.js'), spec, '#3');
});
