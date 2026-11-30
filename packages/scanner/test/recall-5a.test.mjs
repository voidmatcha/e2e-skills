// SPDX-License-Identifier: Apache-2.0
// Recall extensions for P0 shapes the scanner already detects in one spelling.
import test from 'node:test';
import { scan, pw, expectRows } from './recall-harness.mjs';

test('#5a: early-return guards and helpers or custom commands that gate an asserting callback', t => {
  const helper = "import type { Locator } from '@playwright/test';\nexport async function whenVisible(locator: Locator, fn: () => Promise<void>) {\n" +
    '  if (await locator.isVisible()) {\n    await fn();\n  }\n}\nexport async function requireVisible(locator: Locator, fn: () => Promise<void>) {\n' +
    "  if (!(await locator.isVisible())) throw new Error('missing');\n  await fn();\n}\n";
  const spec = pw + "import { whenVisible, requireVisible } from './helpers';\ntest('a', async ({ page }) => {\n  const el = page.getByTestId('status');\n" +
    "  await whenVisible(el, async () => { // TP\n    await expect(el).toHaveText('Saved');\n  });\n" +
    "  await requireVisible(el, async () => { // FP\n    await expect(el).toHaveText('Saved');\n  });\n" +
    "  if (await el.isVisible()) { // FP\n    await expect(el).toHaveText('Saved');\n  } else {\n    throw new Error('expected the element to be visible');\n  }\n" +
    "  if (!(await el.isVisible())) { // FP\n    throw new Error('expected the element to be visible');\n  }\n" +
    "  const dismiss = page.getByRole('button', { name: 'Dismiss' });\n  if (await dismiss.isVisible()) { // FP\n    await dismiss.click();\n  }\n" +
    "  if (!(await el.isVisible())) return; // TP\n  await expect(el).toHaveText('Saved');\n});\n" +
    "test('b', async ({ page, request }) => {\n  const response = await request.get('/api/health');\n  if (!response.ok()) return; // FP\n" +
    "  await expect(page.getByTestId('status')).toHaveText('Saved');\n});\n" +
    "async function lookup(page) {\n  const row = page.getByTestId('row');\n  if ((await row.count()) === 0) return null; // FP\n" +
    "  await expect(row).toBeVisible();\n  return row;\n}\n";
  const commands = "Cypress.Commands.add('ifPresent', (selector, fn) => {\n  cy.get('body').then(($body) => {\n    if ($body.find(selector).length) {\n      fn();\n    }\n  });\n});\n";
  const cy = "import './commands';\ndescribe('s', () => {\n  it('t', () => {\n    cy.get('body').then(($body) => {\n" +
    "      if (!$body.find('.a').length) return; // TP\n      cy.get('.a').should('be.visible');\n    });\n" +
    "    cy.ifPresent('.a', () => { // TP\n      cy.get('.a').should('be.visible');\n    });\n    cy.get('body').then(($body) => {\n" +
    "      if ($body.find('.a').length > 0) { // FP\n        cy.get('.a').should('be.visible');\n      } else {\n        throw new Error('expected element is missing');\n      }\n    });\n  });\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/helpers.ts': helper, 'cypress.config.js': 'module.exports = {};',
    'cypress/e2e/a.cy.js': cy, 'cypress/e2e/commands.js': commands });
  expectRows(p0('a.spec.ts'), spec, '#5a');
  expectRows(p0('a.cy.js'), cy, '#5a');
});

test('#5a guards: data gates and narrowing guards after a hard presence assertion are not gates', t => {
  const helper = "import type { Locator } from '@playwright/test';\nimport { expect } from '@playwright/test';\n" +
    'export async function expectBanner(loc: Locator) { await expect(loc).toBeVisible(); }\n';
  const spec = pw + "import { expectBanner } from './helpers';\nconst users = [{ id: 1, name: 'a' }];\nconst flags = ['a'];\n" +
    "test('a', async ({ page }) => {\n  const user = users.find((u) => u.id === 1);\n  if (!user) return; // FP\n  await expect(page.getByText(user.name)).toBeVisible();\n});\n" +
    "test('b', async ({ page }) => {\n  const a = 1, b = 2;\n  if (Object.is(a, b)) return; // FP\n  await expect(page.locator('h1')).toBeVisible();\n});\n" +
    "test('c', async ({ page }) => {\n  const cfg = users.find((u) => u.id === 2);\n  if (cfg) { await expectBanner(page.locator('.banner')); } // FP\n  await expect(page.locator('h1')).toBeVisible();\n});\n" +
    "test('d', async ({ page }) => {\n  if (users.filter((u) => u.id > 5).length === 0) return; // FP\n  await expect(page.locator('h1')).toBeVisible();\n});\n" +
    "test('e', async ({ page }) => {\n  if (flags.find((f) => f === 'b')) { await expectBanner(page.locator('.b')); } // FP\n  await expect(page.locator('h1')).toBeVisible();\n});\n" +
    "test('f', async ({ page }) => {\n  const box = await page.locator('h1').boundingBox();\n  expect(box).not.toBeNull();\n  const shown = await page.locator('h1').isVisible();\n" +
    "  if (!shown) return; // TP\n  await expect(page.locator('h1')).toHaveText('x');\n});\n" +
    "test('g', async ({ page }) => {\n  const row = page.locator('tr');\n  const count = await row.count();\n  expect(count).toBeTruthy();\n" +
    "  if (!count) return; // FP\n  await expect(row.first()).toHaveText('x');\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/helpers.ts': helper });
  expectRows(p0('a.spec.ts'), spec, '#5a');
});
