// SPDX-License-Identifier: Apache-2.0
// #2 review hint: a test whose title promises a removal and that ends on the
// click that should make it is listed at P2 with reviewHint
// `unverified-final-removal`; every guard below stays silent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { reviewCandidates } from '../src/review-candidates.mjs';
import { inventory } from '../src/inventory.mjs';
import { createScope } from '../src/scope.mjs';
import { summarize } from '../src/report.mjs';

function run(files, name) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-node-2-final-')));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  const manifest = inventory(root);
  assert.equal(manifest.complete, true, JSON.stringify(manifest.errors));
  const sources = new Map(manifest.candidates.map(item => [item.path, fs.readFileSync(item.path)]));
  const filename = path.join(root, name);
  const result = reviewCandidates(sources.get(filename), filename, { scope: createScope({ manifest, sources }) });
  return result.findings.filter(item => item.reviewHint?.rule === 'unverified-final-removal');
}
const lines = findings => findings.map(item => item.line);
const PW = "import { test, expect } from '@playwright/test';\n"; // line 1
const pw = (...body) => run({ 'a.spec.ts': PW + body.join('\n') + '\n' }, 'a.spec.ts');
const cy = (body, support = '') => run({ 'cypress.config.js': 'module.exports = { e2e: {} };\n', 'cypress/support/commands.js': support || '\n',
  'cypress/e2e/a.cy.js': body.join('\n') + '\n' }, 'cypress/e2e/a.cy.js');

test('a Playwright test that ends on the promised removal is a #2 P2 review hint', () => {
  const found = pw(
    "test('removes a member', async ({ page }) => {",                                    // 2
    "  await page.goto('/members');",
    "  const remove = page.getByTestId('member-remove');",
    '  await expect(remove).toBeVisible();',
    '  await remove.click();',                                                            // 6
    '});',
    "test('should revoke a key', async ({ page }) => {",                               // 8
    "  await page.getByLabel('Reason').fill('x');",
    "  await page.getByRole('button', { name: 'Revoke' }).click();",            // 10
    '  // Verify the success message',
    '  await page.waitForTimeout(2000);',
    '});',
    "test('deletes a workspace', async ({ page }) => {",                                  // 14
    "  await test.step('delete it', async () => {",
    "    await page.getByRole('button', { name: 'Delete' }).click();",                   // 16
    '  });',
    '});',
  );
  assert.deepEqual(lines(found), [6, 10, 16]);
  for (const item of found) assert.deepEqual([item.patternId, item.severity, item.disposition], ['#2', 'P2', 'candidate']);
  assert.match(found[0].reviewHint.reason, /nothing after the click can fail/);
  assert.equal(summarize(found, { failOn: 'p0-candidate' }).exitCode, 0, 'a hint never fails the P0 candidate gate');
});

test('Cypress callbacks and custom commands resolve to their last action', () => {
  const found = cy([
    "beforeEach(() => cy.visit('/users')); it('deletes a user', () => {",               // 1
    "  cy.get('.row').within(() => {",
    "    cy.get('.remove').click();",
    "    cy.getByTestID('confirm-btn').click();",                                        // 4
    '  });',
    '});',
    "it('should remove a user as an admin', () => {",                      // 7
    "  cy.get('input[name=reason]').type('left');",
    "  cy.dialogClick('Remove');",                                                        // 9
    '});',
    "it('deletes a name', () => { cy.saveAndCheck(); });",                               // 11 asserts inside
    "it('deletes a title', () => { cy.unknownSave(); });",                               // 12 unresolved
  ], "Cypress.Commands.add('getByTestID', id => cy.get(id));\n" +
     "function dialogClick(label) { return cy.get('[role=dialog]').contains('button', label).click(); }\nCypress.Commands.add('dialogClick', dialogClick);\n" +
     "Cypress.Commands.add('saveAndCheck', () => { cy.get('.delete').click(); cy.get('.toast').should('be.visible'); });\n");
  assert.deepEqual(lines(found), [4, 9]);
});

test('page objects and imported helpers are read, not guessed', () => {
  const files = {
    'pages/list.ts': "import { expect, type Page } from '@playwright/test';\nexport class ListPage {\n  constructor(private readonly page: Page) {}\n" +
      "  async remove() { await this.page.getByRole('button', { name: 'Delete' }).click(); }\n" +
      "  async removeByHelper() { await drop(this.page); }\n  async removeAndCheck() { await this.page.getByRole('button', { name: 'Delete' }).click(); await expect(this.page.getByRole('row')).toHaveCount(0); }\n}\n" +
      "export async function drop(page: Page) { await page.getByRole('button', { name: 'Delete' }).click(); }\n" +
      "export async function dropped(page: Page) { await page.getByRole('button', { name: 'Delete' }).click(); await page.waitForURL('/done'); }\n",
    'a.spec.ts': PW + [
      "import { ListPage, drop, dropped } from './pages/list';",                            // 2
      "test('deletes an item', async ({ page }) => { const list = new ListPage(page);",  // 3
      '  await list.remove();',                                                           // 4
      '});',
      "test('deletes and checks', async ({ page }) => { const list = new ListPage(page);",
      '  await list.removeAndCheck();',
      '});',
      "test('deletes through a helper', async ({ page }) => { const list = new ListPage(page); await list.removeByHelper(); });",
      "test('removes an item', async ({ page }) => {",
      '  await drop(page);',                                                              // 11
      '});',
      "test('removes and waits', async ({ page }) => {",
      '  await dropped(page);',
      '});',
    ].join('\n') + '\n',
  };
  assert.deepEqual(lines(run(files, 'a.spec.ts')), [4, 11]);
});

test('an outcome check, a cleanup step or an unrelated title is not a hint', () => {
  assert.deepEqual(lines(pw(
    "test('deletes a row', async ({ page }) => {",
    "  await page.getByRole('button', { name: 'Delete' }).click();",
    "  await expect(page.getByRole('row')).toHaveCount(0);",
    '});',
    "test('removes a draft', async ({ page }) => {",
    "  await Promise.all([page.waitForResponse('/api'), page.getByRole('button', { name: 'Delete' }).click()]);",
    '});',
    "test('deletes a plan', async ({ page }) => {",
    "  const done = page.waitForResponse('/api');",
    "  await page.getByRole('button', { name: 'Delete' }).click();",
    '  await done;',
    '});',
    "test('creates a report', async ({ page }) => {",                                     // promises no removal
    "  await expect(page.getByText('Report')).toBeVisible();",
    "  await page.getByRole('button', { name: 'Delete' }).click();",
    '});',
    "test('updates a report', async ({ page }) => {",                                     // write titles are out
    "  await page.getByRole('button', { name: 'Save' }).click();",
    '});',
    "test('removes a label twice', async ({ page }) => {",
    "  await page.getByRole('button', { name: 'Delete' }).click();",
    "  await expect(page.getByText('label')).toHaveCount(1);",
    "  await page.getByRole('button', { name: 'Delete' }).click();",                     // same control again
    '});',
    "test('adds and deletes a token', async ({ page }) => {",
    "  await expect(page.getByText('token')).toBeVisible();",
    '  // Clean up so the next run starts empty',
    "  await page.getByRole('button', { name: 'Delete' }).click();",
    '});',
    "test('does not delete a locked row', async ({ page }) => {",
    "  await page.getByRole('button', { name: 'Delete' }).click();",
    '});',
    "test('removes a name', async ({ page }) => {",
    "  await page.getByRole('button', { name: 'Cancel' }).click();",
    '});',
    "test('deletes an account', async ({ page }) => {",
    "  page.on('response', response => { expect(response.status()).toBe(200); });",
    "  await page.getByRole('button', { name: 'Delete' }).click();",
    '});',
  )), []);
  assert.deepEqual(lines(cy([
    "beforeEach(() => cy.visit('/')); it('deletes a note', () => { cy.get('.delete').click(); cy.wait('@deleteNote'); });",
    "it('removes a tag', () => { cy.get('.delete').click(); cy.contains('Tag removed'); });",
  ])), []);
});

test('a step that the next test continues is silent, an isolated test is not', () => {
  const steps = hook => cy([
    `${hook} it('deletes the task', () => { cy.get('.delete').click(); });`,
    "it('has no task', () => { cy.visit('/tasks'); cy.contains('No tasks'); });",
  ]);
  assert.deepEqual(lines(steps('')), []);
  assert.deepEqual(lines(steps("beforeEach(() => cy.visit('/tasks'));")), [1]);
});

test('an unresolved fixture module still counts with a destructured page', () => {
  const body = title => "import { test } from '@app/tests/base';\ntest('" + title + "', async ({ page }) => {\n  await page.getByRole('button', { name: 'Delete' }).click();\n});\n";
  assert.deepEqual(lines(run({ 'a.spec.ts': body('deletes a note') }, 'a.spec.ts')), [3]);
  assert.deepEqual(lines(run({ 'a.spec.ts': body('lists roles') }, 'a.spec.ts')), []);
});

test('an afterEach that asserts, or a title the scan cannot read, is silent', () => {
  assert.deepEqual(lines(pw(
    "test.afterEach(async ({ page }) => { await expect(page.getByRole('alert')).toHaveCount(0); });",
    "test('deletes a note', async ({ page }) => { await page.getByRole('button', { name: 'Delete' }).click(); });",
  )), []);
  assert.deepEqual(lines(run({ 'a.test.ts': "import { test } from 'vitest';\ntest('deletes', async () => { deleteButton.click(); });\n" }, 'a.test.ts')), []);
});

test('a teardown file or a cleanup block is silent', () => {
  const body = PW + "test('deletes a note', async ({ page }) => { await page.getByRole('button', { name: 'Delete' }).click(); });\n";
  assert.deepEqual(lines(run({ 'a.spec.ts': body }, 'a.spec.ts')), [2]);
  assert.deepEqual(lines(run({ 'tear-down.spec.ts': body }, 'tear-down.spec.ts')), []);
  assert.deepEqual(lines(pw("test.describe('Cleanup', () => {",
    "test('deletes a note', async ({ page }) => { await page.getByRole('button', { name: 'Delete' }).click(); });", '});')), []);
});

test('only hooks in the test suite or an enclosing suite can check the outcome', () => {
  const click = "test('deletes a note', async ({ page }) => { await page.getByText('Delete').click(); });";
  const hook = "test.afterEach(async ({ page }) => { await expect(page.getByRole('row')).toHaveCount(0); });";
  assert.deepEqual(lines(pw(
    "test.describe('protected', () => {",
    "  test.describe('nested', () => {", click, '  });',
    hook, '});',
    "test.describe('other', () => {", click, '});',
    click,
  )), [9, 11]);
  assert.deepEqual(lines(pw(click, hook)), []);
});

test('Cypress sibling teardown does not suppress a missing deletion check', () => {
  const click = "it('removes a tag', () => { cy.contains('Remove').click(); });";
  assert.deepEqual(lines(cy([
    "describe('first', () => {",
    "  afterEach(() => cy.get('.tag').should('not.exist'));", click, '});',
    "describe('second', () => {", click, '});',
  ])), [6]);
});

test('a negative confirmation or reverse action is not the removal control', () => {
  const click = name => `test('deletes a card', async ({ page }) => { await page.getByRole('button', { name: "${name}" }).click(); });`;
  assert.deepEqual(lines(pw(
    click("Don't delete"), click('Do not remove'), click('Undo delete'),
    click('Undelete'), click('Unarchive'), click('Delete'), click('Yes, remove'),
  )), [7, 8]);
});

test('destroy inflections count, malformed verb stems do not', () => {
  const row = verb => `test('${verb} the workspace', async ({ page }) => { await page.getByText('Destroy').click(); });`;
  assert.deepEqual(lines(pw(row('destroys'), row('destroyed'), row('destroying'), row('delet'), row('revok'))), [2, 3, 4]);
});

test('a registration helper can run under a suite hook', () => {
  assert.deepEqual(lines(pw(
    "function register() { test('removes a card', async ({ page }) => { await page.getByText('Remove').click(); }); }",
    "test.describe.serial('cards', () => {",
    "  test.afterEach(async ({ page }) => { await expect(page.getByRole('row')).toHaveCount(0); });",
    "  register();",
    "});",
    "test.describe.only('other', () => {",
    "  test('removes a card', async ({ page }) => { await page.getByText('Remove').click(); });",
    "});",
  )), [8]);
});

test('returning the click still leaves the result unchecked', () => {
  assert.deepEqual(lines(pw(
    "test('deletes a card', async ({ page }) => page.getByText('Delete').click());",
    "test('removes a card', async ({ page }) => { return await page.getByText('Remove').click(); });",
    "test('deletes a card', async ({ page }) => { await page.getByText('Delete').click(); return expect(page.getByText('Card')).toHaveCount(0); });",
    "test('deletes a card', async ({ page }) => page.getByText('Delete').click().then(() => expect(page.getByText('Card')).toHaveCount(0)));",
  )), [2, 3]);
  assert.deepEqual(lines(cy([
    "beforeEach(() => cy.visit('/cards'));",
    "it('deletes a card', () => { return cy.contains('Delete').click(); });",
    "it('deletes a card', () => cy.contains('Delete').click().should('not.exist'));",
  ])), [2]);
});

test('page actions take a selector, locator options and arbitrary receivers do not', () => {
  assert.deepEqual(lines(pw(
    "test('deletes a card', async ({ page }) => { await page.click('#delete-card'); });",
    "test('removes a card', async ({ page: tab }) => { await tab.tap('[data-id=remove]'); });",
    "test('deletes a card', async ({ page }) => { await page.dblclick('#delete'); });",
    "test('deletes a card', async ({ page }) => { await page.click('#cancel-delete'); });",
    "test('deletes a card', async ({ page }) => { await widget.click('Delete'); });",
    "test('deletes a card', async ({ page }) => { await page.locator('button').click(deleteOptions); });",
  )), [2, 3, 4]);
});

test('an actionability trial or a negative answer cannot perform a removal', () => {
  assert.deepEqual(lines(pw(
    "test('deletes a card', async ({ page }) => { await page.getByText('Delete').click({ trial: true }); });",
    "test('deletes a card', async ({ page }) => { await page.getByText('Delete').click({ trial: false }); });",
    "test('deletes a card', async ({ page }) => { await page.getByTestId('delete-no').click(); });",
    "test('deletes a card', async ({ page }) => { await page.getByTestId('delete-note').click(); });",
  )), [3, 5]);
});

test('step options do not hide a final removal or turn an assertion into one', () => {
  assert.deepEqual(lines(pw(
    "test('deletes a card', async ({ page }) => {",
    "  await test.step('delete', async () => {",
    "    await page.getByText('Delete').click();",
    "  }, { box: true });",
    "});",
    "test('deletes a card', async ({ page }) => {",
    "  await test.step('delete', async () => {",
    "    await page.getByText('Delete').click();",
    "    await expect(page.getByText('Card')).toHaveCount(0);",
    "  }, { timeout: 5000 });",
    "});",
  )), [4]);
});

test('a negation in surrounding content is not a negative answer', () => {
  assert.deepEqual(lines(pw(
    "test('deletes a card', async ({ page }) => { await page.getByText('No description').getByText('Delete').click(); });",
    "test('deletes a card', async ({ page }) => { await page.getByTestId('delete-dialog').getByText('No').click(); });",
  )), [2]);
});
