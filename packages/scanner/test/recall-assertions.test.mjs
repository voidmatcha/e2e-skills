// SPDX-License-Identifier: Apache-2.0
// Recall extensions for P0 shapes the scanner already detects in one spelling.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, pw, expectRows } from './recall-harness.mjs';

test('#8a/#8b/#8c: void, chained, unawaited, Promise.all, returned and helper-produced values are dropped', t => {
  const helper = "import type { Locator } from '@playwright/test';\nexport const isShown = (locator: Locator) => locator.isVisible();\n" +
    'export class Presence {\n  constructor(private readonly target: Locator) {}\n  async isShown() {\n    return this.target.isVisible();\n  }\n}\n';
  const spec = pw + "import { isShown, Presence } from './helpers';\n" +
    "const firstOf = (locator: import('@playwright/test').Locator) => locator.first();\n" +
    "test('a', async ({ page }) => {\n  const el = page.getByTestId('status');\n" +
    "  void page.getByTestId('status'); // TP\n  page.getByTestId('status').first(); // TP\n  firstOf(el); // TP\n" +
    "  el.isVisible(); // TP\n  await Promise.all([el.isVisible(), el.isEnabled()]); // TP\n  await isShown(el); // TP\n" +
    "  await new Presence(el).isShown(); // TP\n  void expect(el).toBeVisible; // TP\n" +
    "  const visible = await el.isVisible(); // FP\n  expect(visible).toBe(true); // FP\n  await el.waitFor({ state: 'visible' }); // FP\n" +
    "  await el.hover(); // FP\n  const target = el; // FP\n  await expect(target).toBeVisible(); // FP\n  await Promise.all([el.click()]); // FP\n" +
    "  for (const step of [() => el.click()]) {\n    await step(); // FP\n  }\n});\n" +
    "test('b', async ({ page }) => {\n  return expect(page.getByTestId('status')).toBeVisible; // TP\n});\n" +
    "export function shown(locator) {\n  return expect(locator).toBeVisible; // FP\n}\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/helpers.ts': helper });
  const rows = p0('a.spec.ts').map(row => row.replace(/^#8[abc]/, '#8'));
  expectRows(rows, spec, '#8');
});

test('#4f: matcher synonyms, double negation, awaited all() and other assertion positions', t => {
  const spec = pw + "test('a', async ({ page }) => {\n  const el = page.getByTestId('status');\n" +
    '  expect(el).not.toBe(null); // TP\n  expect(el).not.toBeFalsy(); // TP\n  expect(!!el).toBe(true); // TP\n' +
    '  expect(await el.all()).toBeTruthy(); // TP\n  expect.soft(el).toBeTruthy(); // TP\n  test.expect(el).toBeTruthy(); // TP\n' +
    "  for (const row of await page.locator('li').all()) {\n    expect(row).toBeTruthy(); // TP\n  }\n" +
    '  expect(el).toBe(true); // FP\n  expect(await el.textContent()).toBeTruthy(); // FP\n  expect(await el.boundingBox()).not.toBeNull(); // FP\n' +
    "  expect(await el.count()).toBeTruthy(); // FP\n  expect(await el.getAttribute('data-state')).not.toBe(null); // FP\n" +
    '  expect(!!(await el.textContent())).toBe(true); // FP\n});\n' +
    "test('b', async ({ page }) => {\n  return expect(page.locator('.save')).toBeTruthy(); // TP\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec });
  expectRows(p0('a.spec.ts'), spec, '#4f');
});

test('#4f: nullness checks on an awaited boolean or array Locator read always pass; real checks do not', t => {
  const spec = pw + "test('a', async ({ page }) => {\n  const el = page.getByTestId('status');\n" +
    '  expect(await el.isVisible()).toBeDefined(); // TP\n  expect(await el.isChecked()).not.toBeNull(); // TP\n' +
    '  expect(await el.isEnabled()).not.toBeUndefined(); // TP\n  expect(await el.isHidden()).not.toBe(undefined); // TP\n' +
    '  expect(await el.all()).toBeDefined(); // TP\n  expect(await el.all()).not.toBeNull(); // TP\n' +
    '  expect(await el.isVisible()).toBeTruthy(); // FP\n  expect(await el.isVisible()).toBe(true); // FP\n' +
    '  expect(await el.isChecked()).not.toBeFalsy(); // FP\n  expect(await el.textContent()).not.toBeNull(); // FP\n' +
    "  const store = { isVisible: async () => undefined };\n  expect(await store.isVisible()).toBeDefined(); // FP\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec });
  expectRows(p0('a.spec.ts'), spec, '#4f');
});

test('#4f: page.frame() and awaited waitForEvent() subjects resolve without unresolved analysis', t => {
  const spec = pw + "test('a', async ({ page, context }) => {\n" +
    "  expect(page.frame('main')).not.toBeNull(); // FP\n  const frame = page.frame({ name: 'main' });\n  expect(frame).toBeTruthy(); // FP\n" +
    "  expect(page.frame('main')).not.toBe(null); // FP\n  expect(page.frame('main')).toBeDefined(); // TP\n" +
    "  expect(frame).not.toBeUndefined(); // TP\n" +
    "  const popupPromise = page.waitForEvent('popup');\n  await page.getByText('open').click();\n" +
    "  const popup = await popupPromise;\n  expect(popup).toBeDefined(); // FP\n" +
    "  const [download] = await Promise.all([page.waitForEvent('download'), page.getByText('get').click()]);\n" +
    "  expect(download).not.toBeNull(); // FP\n  const tab = await context.waitForEvent('page');\n  expect(tab).toBeTruthy(); // FP\n});\n";
  const { report, p0 } = scan(t, { 'tests/a.spec.ts': spec });
  expectRows(p0('a.spec.ts'), spec, '#4f');
  assert.deepEqual(report.execution.diagnostics ?? [], []);
});

test('#4f: an unawaited or mutable event wait stays unresolved rather than silently passing', t => {
  const spec = pw + "test('a', async ({ page }) => {\n" +
    "  const pending = page.waitForEvent('download');\n  expect(pending).toBeDefined();\n" +
    "  let later = await page.waitForEvent('popup');\n  later = await page.waitForEvent('popup');\n  expect(later).toBeDefined();\n});\n";
  const { report } = scan(t, { 'tests/a.spec.ts': spec });
  const lines = (report.execution.diagnostics ?? []).filter(d => d.detector === 'assertions').map(d => d.line);
  assert.ok(lines.includes(4) && lines.includes(7), JSON.stringify(report.execution.diagnostics));
});

test('#4a: boolean comparisons, negated matchers and constant bounds on nonnegative counts', t => {
  const spec = pw + "test('a', async ({ page }) => {\n  const el = page.getByTestId('status');\n" +
    '  const n = await el.count();\n  expect(n >= 0).toBe(true); // TP\n  expect(n < 0).toBe(false); // TP\n' +
    '  expect(await el.count()).not.toBeLessThan(0); // TP\n  const MIN = 0;\n  expect(await el.count()).toBeGreaterThanOrEqual(MIN); // TP\n' +
    '  const NONE = -1;\n  expect(await el.count()).toBeGreaterThan(NONE); // TP\n' +
    '  const labels = await el.allTextContents();\n  expect(labels.length).toBeGreaterThan(-1); // TP\n' +
    '  expect(n > 0).toBe(true); // FP\n  expect(n >= 1).toBeTruthy(); // FP\n  expect(await el.count()).not.toBeLessThan(1); // FP\n' +
    "  const store = { count: async () => 3 };\n  expect(await store.count()).toBeGreaterThan(-1); // FP\n" +
    "  expect(labels.indexOf('x')).not.toBeLessThan(0); // FP\n  expect(n >= 0).toBe(false); // FP\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec });
  expectRows(p0('a.spec.ts'), spec, '#4a');
});

test('Cypress #4a/#4f: invariant length chainers and plain Chai truthiness of jQuery collections', t => {
  const helper = 'export const countMatches = (selector) => Cypress.$(selector).length;\nexport const query = (selector) => Cypress.$(selector);\n';
  const spec = "import { countMatches, query } from './helpers';\nconst countOf = (selector) => Cypress.$(selector).length;\n" +
    "describe('s', () => {\n  it('t', () => {\n    cy.visit('/');\n" +
    "    cy.get('.row').its('length').should('be.gte', 0); // TP\n    cy.get('.row').should('have.length.gte', 0); // TP\n" +
    "    cy.get('.row').should('have.length.at.least', 0); // TP\n    cy.get('.row').then(($els) => {\n      expect($els.length).to.be.at.least(0); // TP\n" +
    "      expect($els.is(':visible') || true).to.be.true; // TP\n      expect($els.length >= 0).to.be.true; // TP\n      expect($els.find('.x')).to.be.ok; // TP\n    });\n" +
    "    expect(Cypress.$('.row').length).to.be.greaterThan(-1); // TP\n    expect(countOf('.row')).to.be.gte(0); // TP\n" +
    "    expect(countMatches('.row')).to.be.gte(0); // TP\n    const $match = Cypress.$('.row');\n    expect($match).to.not.be.null; // TP\n" +
    "    expect(query('.row')).to.not.be.undefined; // TP\n    cy.wrap(Cypress.$('.row')).should('be.ok'); // TP\n" +
    "    cy.get('.row').its('length').should('be.gt', 0); // FP\n    cy.get('.row').should('have.length.gte', 1); // FP\n" +
    "    expect(Cypress.$('.row').length).to.be.greaterThan(0); // FP\n    expect(Cypress.$('.row').length).to.be.ok; // FP\n" +
    "    cy.get('.row').should('exist'); // FP\n    expect(Cypress.$('.row').text().trim()).to.be.ok; // FP\n" +
    "    cy.get('.row').should('have.length', 0); // FP\n  });\n});\n";
  const { p0 } = scan(t, { 'cypress.config.js': 'module.exports = {};', 'cypress/e2e/a.cy.js': spec, 'cypress/e2e/helpers.js': helper });
  const rows = p0('a.cy.js').map(row => row.replace(/^#4[af]/, '#4'));
  expectRows(rows, spec, '#4');
});
