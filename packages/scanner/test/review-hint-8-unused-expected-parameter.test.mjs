// SPDX-License-Identifier: Apache-2.0
// #8 review hint: a verify/assert helper that never reads a parameter checks
// nothing about the value its callers pass. The helper is listed at P2 with
// reviewHint `unused-expected-parameter`; every guard below stays silent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { reviewCandidates } from '../src/review-candidates.mjs';
import { inventory } from '../src/inventory.mjs';
import { createScope } from '../src/scope.mjs';
import { summarize } from '../src/report.mjs';

function run(text, name = 'Page.po.ts') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-node-8-hint-')));
  const filename = path.join(root, name);
  fs.writeFileSync(filename, text);
  fs.writeFileSync(path.join(root, 'example.spec.ts'), "import { test } from '@playwright/test';\nimport './Page.po';\ntest('x', async () => {});\n");
  const manifest = inventory(root);
  assert.equal(manifest.complete, true, JSON.stringify(manifest.errors));
  const sources = new Map(manifest.candidates.map(item => [item.path, fs.readFileSync(item.path)]));
  return reviewCandidates(sources.get(filename), filename, { scope: createScope({ manifest, sources }) });
}
const rows = result => (assert.deepEqual(result.diagnostics, []), result.findings).filter(f => f.reviewHint?.rule === 'unused-expected-parameter')
  .map(f => [f.line, f.patternId, f.severity, f.disposition]);
const HEAD = "import { expect, type Page, type Locator } from '@playwright/test';\n"; // line 1

test('verify helpers that never read a parameter are #8 review hints', () => {
  const result = run(HEAD + [
    'export class InvoicesPage {',                                                       // 2
    '  constructor(private page: Page, private confirmDialog: Locator) {}',              // 3
    '  async verifyElementIsDeleted(text: string) {',                                    // 4 void only
    '    void text;',
    "    await this.confirmDialog.waitFor({ state: 'detached' });",
    '  }',
    '  async assertRowGone(name: string) {',                                             // 8 logged only
    "    console.log('checking', name);",
    "    await expect(this.page.locator('tr')).toHaveCount(0);",
    '  }',
    '  checkTitle = async (_title: string) => {',                                        // 12 underscore, unread
    '    await expect(this.page).toHaveURL(/invoices/);',
    '  };',
    '  async ensureSaved(id: string, label: string) {',                                  // 15 label unread
    "    await expect(this.page.getByTestId(id)).toBeVisible();",
    '  }',
    '}',
    'export const verifySentBadge = async (index) => {',                                 // 19 arrow const
    '  void index;',
    "  await expect(getPage().locator('.badge')).toBeVisible();",
    '};',
    'export function expectEmpty(list: Locator) {}',                                     // 23 empty body
    'declare function getPage(): Page;',
  ].join('\n') + '\n');
  assert.deepEqual(rows(result), [[4, '#8', 'P2', 'candidate'], [8, '#8', 'P2', 'candidate'],
    [12, '#8', 'P2', 'candidate'], [15, '#8', 'P2', 'candidate'], [19, '#8', 'P2', 'candidate'], [23, '#8', 'P2', 'candidate']]);
  const label = result.findings.find(f => f.line === 15 && f.reviewHint);
  assert.equal(label.column, 33, 'anchors on the unread parameter, not the used one');
  assert.match(label.reviewHint.reason, /never reads this parameter/);
  const summary = summarize(result.findings, { failOn: 'p0-candidate' });
  assert.equal(summary.counts.p0 + summary.counts.p0Candidate, 0, 'hints stay outside the P0 counts');
  assert.equal(summary.exitCode, 0, 'and outside every --fail-on gate');
});

test('Cypress custom commands with a verify name are covered', () => {
  const result = run([
    "Cypress.Commands.add('verifyToast', (message: string) => {",                       // 1
    "  cy.log(message);",
    "  cy.get('.toast').should('be.visible');",
    '});',
    "Cypress.Commands.add('verifyBanner', (message: string) => {",                      // 5 used
    "  cy.get('.banner').should('contain.text', message);",
    '});',
    "Cypress.Commands.add('login', (user: string) => { cy.visit('/'); });",              // 8 not a verify name
  ].join('\n') + '\n', 'commands.ts');
  assert.deepEqual(rows(result), [[1, '#8', 'P2', 'candidate']]);
});

test('false-positive guards: used, destructured, non-verify names and arguments stay silent', () => {
  const result = run(HEAD + [
    'export class Guards {',                                                             // 2
    '  constructor(private page: Page) {}',
    '  async verifyText(text: string) { await expect(this.page.locator("h1")).toHaveText(text); }',
    '  async verifyStep(text: string) { await test.step(`verify ${text}`, async () => {}); }', // template read counts
    '  async verifyRow({ name, count }: { name: string; count: number }) { await expect(this.page.getByText(name)).toBeVisible(); }',
    '  async verifyShorthand(id: string) { await this.check({ id }); }',
    '  async check(options: { id: string }) { await expect(this.page.getByTestId(options.id)).toBeVisible(); }',
    '  async verifyLater(text: string) { const run = () => expect(this.page.getByText(text)).toBeVisible(); await run(); }',
    '  async verifyArguments(text: string) { await expect(this.page.getByText(arguments[0])).toBeVisible(); }',
    '  async verifyDefault(text: string, other = text) { await expect(this.page.getByText(other)).toBeVisible(); }',
    '  async checkout(cart: string) { await this.page.goto("/checkout"); }',              // checkout is not check*
    '  async expectations(n: number) { await this.page.goto("/"); }',                    // not expect + capital
    '  async clickSave(id: string) { await this.page.click("#save"); }',                 // not a verify helper
    '  abstractLike?(text: string): Promise<void>;',
    '}',
    'export interface Checks { verifyX(text: string): Promise<void>; }',                 // body-less signature
    'declare const test: { step(title: string, body: () => Promise<void>): Promise<void> };',
  ].join('\n') + '\n');
  assert.deepEqual(rows(result), []);
});
