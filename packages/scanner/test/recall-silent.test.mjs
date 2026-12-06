// SPDX-License-Identifier: Apache-2.0
// Silent P0 paths closed by recall384: each shape either reports its P0 (a
// `// TP` line) or leaves the scan INCOMPLETE through a P0 detector. Every
// shape has a guard (`// FP` lines, or a clean COMPLETE scan).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scan, pw, expectRows } from './recall-harness.mjs';

const P0_DETECTORS = new Set(['assertions', 'catchHandlers', 'controlFlow', 'cypressCallbacks', 'conditionalAssertions', 'focusedTests', 'reviewCandidates']);
function p0Diagnostics(report, file) {
  return (report.execution?.diagnostics ?? []).filter(item => P0_DETECTORS.has(item.detector) && (!file || path.basename(item.file ?? '') === file));
}
function incomplete(t, files, file) {
  const { report } = scan(t, files);
  assert.equal(report.status, 'INCOMPLETE');
  assert.ok(p0Diagnostics(report, file).length > 0, JSON.stringify(report.execution?.diagnostics));
}
function clean(t, files) {
  const { report } = scan(t, files);
  assert.deepEqual(report.findings.filter(item => item.severity === 'P0').map(item => `${item.patternId}:${item.line}`), []);
  assert.deepEqual(p0Diagnostics(report), []);
}

test('#7: object, namespace, comma, rebound, parameter and default-import focus roots', t => {
  const helper = "import { test } from '@playwright/test';\nexport const focus = test.only;\nexport const plain = test;\n";
  const spec = pw + "import * as h from './helpers';\nimport pw from '@playwright/test';\n" +
    "const api = { run: test.only, other: test };\n" +
    "const comma = (0, test.only);\nconst rebound = test.only.bind(null);\n" +
    "function register(t) { t.only('p', async () => {}); } // TP\nregister(test);\n" +
    "function plainCall(t) { t.only('q'); } // FP\nplainCall({ only: (label) => label });\n" +
    "api.run('a', async () => {}); // TP\napi.other('b', async () => {}); // FP\n" +
    "h.focus('c', async () => {}); // TP\nh.plain('d', async () => {}); // FP\n" +
    "comma('e', async () => {}); // TP\nrebound('f', async () => {}); // TP\n" +
    "pw.test.only('g', async () => {}); // TP\npw.test.skip('h', async () => {}); // FP\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/helpers.ts': helper });
  expectRows(p0('a.spec.ts'), spec, '#7');
});

test('#7: exported default object fixtures and const aliases written only in dead code', t => {
  const fixtures = "import { test, expect } from '@playwright/test';\nexport default { test, expect };\n";
  const spec = "import fixtures from './fixtures';\nconst focused = fixtures.test.only;\n" +
    "fixtures.test.only('a', async () => {}); // TP\nfocused('b', async () => {}); // TP\n" +
    "function never() { focused = null; }\nfixtures.test('c', async () => {}); // FP\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/fixtures.ts': fixtures });
  expectRows(p0('a.spec.ts'), spec, '#7');
  // A top-level write still drops the alias (the module throws first).
  const written = pw + "const focus = test.only;\nfocus = test;\nfocus('x', async () => {}); // FP\n";
  expectRows(scan(t, { 'tests/b.spec.ts': written }).p0('b.spec.ts'), written, '#7');
});

test('#7: unbound it.only in a spec that imports Cypress helpers stays open', t => {
  incomplete(t, { 'tests/smoke.test.js': "import { login } from './helpers';\nit.only('t', () => { login(); });\n",
    'tests/helpers.js': "export function login() { cy.visit('/login'); }\n" }, 'smoke.test.js');
  // Guard: a helper with no Cypress membership changes nothing.
  clean(t, { 'tests/util.test.js': "import { sum } from './math';\nit('adds', () => { sum(1, 2); });\n",
    'tests/math.js': "export const sum = (a, b) => a + b;\n" });
});

test('#3b: Cypress aliases, window.Cypress and declared globals register the blanket handler', t => {
  const spec = "declare const Cypress: any;\nconst C = Cypress;\n" +
    "C.on('uncaught:exception', () => false); // TP\n" +
    "window.Cypress.on('uncaught:exception', () => false); // TP\n" +
    "C.on('window:before:load', () => {}); // FP\n" +
    "describe('s', () => { it('t', () => { cy.visit('/'); cy.get('.a').should('be.visible'); }); });\n";
  const { p0 } = scan(t, { 'cypress/e2e/a.cy.ts': spec });
  expectRows(p0('a.cy.ts'), spec, '#3b');
  // Guard: a local object named like an alias is not Cypress.
  const local = "const C = { on: (name, fn) => fn };\nC.on('uncaught:exception', () => false); // FP\n" +
    "describe('s', () => { it('t', () => { cy.visit('/'); }); });\n";
  expectRows(scan(t, { 'cypress/e2e/b.cy.ts': local }).p0('b.cy.ts'), local, '#3b');
});

test('#3: trailing cleanup swallows only its own expect; window logging and computed catch', t => {
  const helpers = "import { expect, type Page } from '@playwright/test';\n" +
    "export async function assertNoErrors(page: Page) { await expect(page.locator('.error')).toBeHidden(); }\n" +
    "export async function closeAll(page: Page) { await page.close(); }\n";
  const spec = pw + "import { assertNoErrors, closeAll } from './helpers';\n" +
    "test.afterEach(async ({ page }) => {\n  await assertNoErrors(page).catch(() => {}); // TP\n  await closeAll(page).catch(() => {}); // FP\n});\n" +
    "test('t', async ({ page }) => {\n  try {\n    await page.goto('/');\n  } finally {\n    await expect(page.locator('.done')).toBeVisible().catch(() => {}); // TP\n" +
    "    await assertNoErrors(page).catch(() => {}); // FP\n  }\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/helpers.ts': helpers });
  expectRows(p0('a.spec.ts'), spec, '#3');
  const cy = "describe('s', () => { it('t', () => {\n  cy.window().then((win) => {\n    try {\n      expect(win.document.title).to.not.equal('');\n" +
    "    } catch (e) { // TP\n      win.console.log(e);\n    }\n  });\n}); });\n";
  expectRows(scan(t, { 'cypress/e2e/w.cy.js': cy }).p0('w.cy.js'), cy, '#3');
  // Guard: a recovery call on the window is not logging.
  const recovery = cy.replace('win.console.log(e);', 'win.location.reload();').replace(' // TP', ' // FP');
  expectRows(scan(t, { 'cypress/e2e/r.cy.js': recovery }).p0('r.cy.js'), recovery, '#3');
  incomplete(t, { 'tests/c.spec.ts': pw + "test('t', async ({ page }) => {\n  const m = 'catch';\n  await expect(page.locator('.a')).toBeVisible()[m](() => {});\n});\n" }, 'c.spec.ts');
});

test('#3: runner bindings from an unresolved package keep catch analysis open', t => {
  incomplete(t, { 'tests/a.spec.ts': "import { it, expect } from '@acme/e2e';\nit('t', async ({ page }) => {\n  await expect(page.locator('.a')).toBeVisible().catch(() => {});\n});\n" }, 'a.spec.ts');
  incomplete(t, { 'tests/b.spec.js': "const { test, expect } = require('@acme/e2e');\ntest('t', async ({ page }) => {\n  await expect(page.locator('.a')).toBeVisible().catch(() => {});\n});\n" }, 'b.spec.js');
  // Guard: an unresolved utility import that is not a runner adds nothing.
  clean(t, { 'tests/c.ts': "import { format } from '@acme/strings';\nexport const run = () => Promise.resolve(format('x')).catch(() => {});\n" });
});

test('#4a/#4f/#8a/#8b/#8c: open subjects and new proven shapes', t => {
  const spec = pw + "test('t', async ({ page }) => {\n" +
    "  const wide = page.viewportSize()!.width > 800;\n" +
    "  expect(wide ? page.locator('.a') : page.locator('.b')).toBeTruthy(); // TP\n" +
    "  expect(page.locator('.a') ?? page.locator('.b')).toBeTruthy(); // TP\n" +
    "  expect(wide ? 'a' : 'b').toBeTruthy(); // FP\n" +
    "  const rows = await page.locator('li').all();\n" +
    "  rows.forEach(row => { expect(row).toBeTruthy(); }); // TP\n" +
    "  const names = ['a'];\n  names.forEach(name => { expect(name).toBeTruthy(); }); // FP\n" +
    "  await Promise.race([page.locator('.a').isVisible(), page.waitForTimeout(1000)]); // TP\n" +
    "  await Promise.race([page.goto('/'), page.waitForTimeout(1000)]); // FP\n" +
    "  await test.step('verify', () => expect(page.locator('.a')).toBeVisible); // TP\n" +
    "  await test.step('verify', () => expect(page.locator('.a')).toBeVisible()); // FP\n" +
    "});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec });
  const rows = p0('a.spec.ts');
  for (const line of [4, 5, 8, 11, 13]) assert.ok(rows.some(row => row.endsWith(`:${line}`)), `missing line ${line}: ${rows}`);
  for (const line of [6, 10, 12, 14]) assert.ok(!rows.some(row => row.endsWith(`:${line}`)), `unexpected line ${line}: ${rows}`);
  incomplete(t, { 'tests/b.spec.ts': "import { test } from '@playwright/test';\nimport { verify } from '@acme/e2e';\n" +
    "test('t', async ({ page }) => { verify(page.locator('.a')).toBeTruthy(); });\n" }, 'b.spec.ts');
  incomplete(t, { 'tests/c.spec.ts': pw + "export function check(loc) { expect(loc)['toBeTruthy'](); }\n" }, 'c.spec.ts');
  incomplete(t, { 'tests/d.spec.ts': pw + "test('t', async ({ page }) => {\n  const args = [page.locator('.a')] as const;\n  expect(...args).toBeTruthy();\n});\n" }, 'd.spec.ts');
  incomplete(t, { 'tests/e.spec.ts': pw + "test('t', async ({ page }) => {\n  const stats = await page.evaluate(() => (window as any).stats);\n" +
    "  expect(stats.total ?? -1).toBeGreaterThanOrEqual(0);\n});\n" }, 'e.spec.ts');
  incomplete(t, { 'tests/g.spec.ts': pw + "declare const page: any;\ntest('t', async () => { page.getByRole('button'); });\n" }, 'g.spec.ts');
  // Guards: a resolved non-Locator and a proven search fallback stay clean.
  clean(t, { 'tests/h.spec.ts': pw + "test('t', async ({ page }) => {\n  const items = ['a'];\n  expect(items.indexOf('a') ?? -1).toBeGreaterThanOrEqual(0);\n" +
    "  expect(await page.title()).toBeTruthy();\n});\n" });
});

test('#5a: && with a page-object assertion, unresolved gates, exported helpers and type-only files', t => {
  const dashboard = "import { expect, type Page } from '@playwright/test';\nexport class Dashboard {\n  constructor(private readonly page: Page) {}\n" +
    "  async expectBanner() { await expect(this.page.locator('.banner')).toHaveText('Saved'); }\n  async dismiss() { await this.page.locator('.x').click(); }\n}\n";
  const spec = pw + "import { Dashboard } from './dashboard';\ntest('t', async ({ page }) => {\n  const dashboard = new Dashboard(page);\n" +
    "  const shown = await page.locator('.banner').isVisible();\n  shown && await dashboard.expectBanner(); // TP\n  shown && await dashboard.dismiss(); // FP\n});\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/dashboard.ts': dashboard });
  expectRows(p0('a.spec.ts'), spec, '#5a');
  const helpers = "import { expect } from '@playwright/test';\nexport async function check(page, strict) {\n  if (strict) { // TP\n" +
    "    await expect(page.locator('.banner')).toHaveText('Saved');\n  }\n}\n";
  const caller = "import { test } from '@playwright/test';\nimport { check } from './helpers';\nconst STRICT = false;\n" +
    "test('t', async ({ page }) => { await check(page, false); await check(page, STRICT); });\n";
  expectRows(scan(t, { 'tests/helpers.ts': helpers, 'tests/a.spec.ts': caller }).p0('helpers.ts'), helpers, '#5a');
  // Guard: one caller passing true keeps the branch reachable.
  const reachable = caller.replace('await check(page, STRICT);', 'await check(page, true);');
  expectRows(scan(t, { 'tests/helpers.ts': helpers.replace(' // TP', ' // FP'), 'tests/a.spec.ts': reachable }).p0('helpers.ts'),
    helpers.replace(' // TP', ' // FP'), '#5a');
  incomplete(t, { 'tests/helpers.ts': helpers.replace(' // TP', '') }, 'helpers.ts');
  incomplete(t, { 'tests/assertions.ts': "import { expect, type Page } from '@playwright/test';\n" +
      "export async function bannerShown(page: Page) { await expect(page.locator('.banner')).toHaveText('Saved'); }\n",
    'tests/checks.ts': "import type { Page } from '@playwright/test';\nimport { bannerShown } from './assertions';\n" +
      "export async function check(page: Page) {\n  if (await page.locator('.banner').count() > 0) { await bannerShown(page); }\n}\n" }, 'checks.ts');
});

test('#5a: exported helpers gated on an options entry or a destructured flag that every caller passes falsy', t => {
  const helpers = "import { expect, type Page } from '@playwright/test';\n" +
    "export async function viaOptions(page: Page, options: { check: boolean }) {\n  if (options.check) await expect(page.locator('.a')).toHaveCount(1); // TP\n}\n" +
    "export async function viaBinding(page: Page, { check }: { check?: boolean }) {\n  if (check) await expect(page.locator('.a')).toHaveCount(1); // TP\n}\n" +
    "export async function reachable(page: Page, options: { check: boolean }) {\n  if (options.check) await expect(page.locator('.a')).toHaveCount(1); // FP\n}\n" +
    "export async function withDefault(page: Page, { check = true }: { check?: boolean }) {\n  if (check) await expect(page.locator('.a')).toHaveCount(1); // FP\n}\n";
  const spec = "import { test } from '@playwright/test';\nimport { viaOptions, viaBinding, reachable, withDefault } from './helpers';\n" +
    "test('t', async ({ page }) => {\n  await viaOptions(page, { check: false });\n  await viaBinding(page, {});\n" +
    "  await reachable(page, { check: false });\n  await reachable(page, { check: true });\n  await withDefault(page, {});\n});\n";
  expectRows(scan(t, { 'tests/helpers.ts': helpers, 'tests/a.spec.ts': spec }).p0('helpers.ts'), helpers, '#5a');
  // A later check covers the gate only when it checks the same subject; a
  // setup branch (an action, then its confirmation) is never reported; a
  // call that can never run (`if (false)`) is no coverage.
  const later = "import { expect, type Page } from '@playwright/test';\n" +
    "export async function sameLater(page: Page, strict: boolean) {\n  if (strict) { // FP\n    await expect(page.locator('.dialog')).toBeVisible();\n  }\n" +
    "  await expect(page.locator('.dialog')).toBeVisible();\n}\n" +
    "export async function otherLater(page: Page, strict: boolean) {\n  if (strict) { // TP\n    await expect(page.locator('.banner')).toHaveText('Saved');\n  }\n" +
    "  await expect(page.locator('body')).toBeVisible();\n}\n" +
    "export async function setupStep(page: Page, mobile: boolean) {\n  if (mobile) { // FP\n    await page.locator('.menu').click();\n" +
    "    await expect(page.locator('.dialog')).toBeVisible();\n  }\n}\n" +
    "export async function deadCaller(page: Page, strict: boolean) {\n  if (strict) { // TP\n    await expect(page.locator('.toast')).toBeVisible();\n  }\n}\n";
  const callers = "import { test, expect } from '@playwright/test';\nimport { sameLater, otherLater, setupStep, deadCaller } from './later';\n" +
    "test('t', async ({ page }) => {\n  await sameLater(page, false);\n  await otherLater(page, false);\n  await setupStep(page, false);\n" +
    "  await deadCaller(page, false);\n  if (false) await deadCaller(page, true);\n});\n";
  expectRows(scan(t, { 'tests/later.ts': later, 'tests/b.spec.ts': callers }).p0('later.ts'), later, '#5a');
});

test('#3: a page object imported by a test swallows a proven assertion', t => {
  const pom = "import { expect, type Page } from '@playwright/test';\nexport class CounterPage {\n  constructor(private readonly page: Page) {}\n" +
    "  async expectCount(n: number) {\n    try { await expect(this.page.locator('.count')).toHaveText(String(n)); } catch {} // TP\n  }\n" +
    "  async expectStrict(n: number) {\n    try { await expect(this.page.locator('.count')).toHaveText(String(n)); } catch (e) { throw e; } // FP\n  }\n" +
    "  async dismiss() {\n    try { await this.page.locator('.x').click({ timeout: 500 }); } catch {} // FP\n  }\n" +
    "  async shown() {\n    try { await expect(this.page.locator('.x')).toBeVisible(); return true; } catch { return false; } // FP\n  }\n}\n";
  const spec = "import { test } from '@playwright/test';\nimport { CounterPage } from './counter.page';\n" +
    "test('t', async ({ page }) => { const c = new CounterPage(page); await c.expectCount(1); await c.expectStrict(1); await c.dismiss(); });\n";
  expectRows(scan(t, { 'tests/counter.page.ts': pom, 'tests/a.spec.ts': spec }).p0('counter.page.ts'), pom, '#3');
});

test('inventory: TypeScript specs under build/, out/ or coverage/ stay excluded but are listed as not analysed', t => {
  const spec = pw + "test.only('t', async ({ page }) => { await expect(page).toHaveTitle('x'); });\n";
  const { report } = scan(t, { 'e2e/build/a.spec.ts': spec, 'tests/out/b.test.ts': spec, 'tests/coverage/c.cy.ts': spec,
    'tests/build/compiled.spec.js': spec, 'tests/build/types.spec.d.ts': 'export {};\n', 'dist/d.spec.ts': spec,
    'tests/build/helper.ts': 'export const x = 1;\n' });
  assert.equal(report.status, 'INCOMPLETE');
  assert.deepEqual(report.findings.filter(item => item.severity === 'P0'), []);
  const listed = report.execution.diagnostics.filter(item => item.code === 'excluded-spec');
  assert.ok(listed.every(item => item.detector === 'inventory'));
  assert.deepEqual(listed.map(item => item.file.split(path.sep).slice(-3).join('/')).sort(), ['e2e/build/a.spec.ts', 'tests/coverage/c.cy.ts', 'tests/out/b.test.ts']);
  assert.deepEqual(report.incompleteSummary.groups.filter(group => group.code === 'excluded-spec').map(group => group.count), [3]);
  // Guard: generated JS, declaration files and dist/ (a hard exclusion) are not listed.
  const { report: clean } = scan(t, { 'tests/build/compiled.spec.js': spec, 'dist/d.spec.ts': spec, 'tests/out/types.spec.d.ts': 'export {};\n',
    'tests/real.spec.ts': pw + "test('t', async ({ page }) => { await expect(page).toHaveTitle('x'); });\n" });
  assert.equal(clean.status, 'COMPLETE');
  assert.deepEqual(clean.execution.diagnostics.filter(item => item.code === 'excluded-spec'), []);
});

test('holdout7 shapes: Promise and Locator truthiness, dropped state reads, empty contain, bare Chai expect', t => {
  const spec = pw + "import { makePom } from '@acme/pages';\n" +
    "const widget = { isVisible() { return true; } };\n" +
    "test('t', async ({ page }) => {\n" +
    "  const save = page.locator('.save');\n" +
    "  const pom = makePom(page);\n" +
    "  expect(save.isVisible()).toBeTruthy(); // TP\n" +
    "  expect(pom.save.isEnabled()).not.toBeNull(); // TP\n" +
    "  expect(await save).toBeTruthy(); // TP\n" +
    "  await save.isVisible(); // TP\n" +
    "  pom.banner.isVisible(); // TP\n" +
    "  expect(await save.isVisible()).toBe(true); // FP\n" +
    "  const shown = await pom.save.isVisible(); // FP\n" +
    "  expect(shown).toBe(true); // FP\n" +
    "  expect(widget.isVisible()).toBeTruthy(); // FP\n" +
    "  widget.isVisible(); // FP\n" +
    "});\n";
  const rows = scan(t, { 'tests/a.spec.ts': spec }).p0('a.spec.ts');
  const lines = spec.split('\n');
  lines.forEach((line, index) => {
    if (line.includes('// TP')) assert.ok(rows.some(row => row.endsWith(`:${index + 1}`)), `missing line ${index + 1}: ${rows}`);
    if (line.includes('// FP')) assert.ok(!rows.some(row => row.endsWith(`:${index + 1}`)), `unexpected line ${index + 1}: ${rows}`);
  });
  const cy = "describe('s', () => {\n  it('t', () => {\n    cy.visit('/');\n" +
    "    cy.get('.title').should('contain', ''); // TP\n" +
    "    cy.get('.title').should('contain.text', ''); // TP\n" +
    "    expect(cy.get('.title')); // TP\n" +
    "    cy.get('.title').should('contain', 'Welcome'); // FP\n" +
    "    cy.get('.title').should('have.text', ''); // FP\n" +
    "    cy.get('.title').then(($el) => { expect($el.text()).to.contain('Welcome'); }); // FP\n" +
    "    const chain = cy.get('.row');\n    expect(chain); // TP\n" +
    "    cy.get('.title').then(($el) => { expect($el); }); // FP\n" +
    "  });\n});\n";
  const cyRows = scan(t, { 'cypress/e2e/a.cy.js': cy }).p0('a.cy.js');
  cy.split('\n').forEach((line, index) => {
    if (line.includes('// TP')) assert.ok(cyRows.some(row => row.endsWith(`:${index + 1}`)), `missing cy line ${index + 1}: ${cyRows}`);
    if (line.includes('// FP')) assert.ok(!cyRows.some(row => row.endsWith(`:${index + 1}`)), `unexpected cy line ${index + 1}: ${cyRows}`);
  });
});

test('codex review: recursive and self-referential shapes do not throw; one detector failure stays local', t => {
  const recursive = pw + "function register(t, recur = false) { t.only('x', async () => {}); if (recur) register(t); }\nregister(test);\n" +
    "expect(page.locator('.a')).toBeTruthy();\n";
  const { report } = scan(t, { 'tests/a.spec.ts': recursive.replace("expect(page", "test('y', async ({ page }) => { expect(page") + " });\n" });
  assert.ok(!report.execution.diagnostics.some(item => item.code === 'candidate-unavailable'), JSON.stringify(report.execution.diagnostics));
  assert.ok(report.findings.some(item => item.patternId === '#4f'), 'other detectors still report');
  const self = { 'tests/fixtures.ts': "import self from './fixtures';\nexport default { test: self.test };\n",
    'tests/b.spec.ts': "import fixtures from './fixtures';\nfixtures.test.only('x', async () => {});\n" };
  const selfReport = scan(t, self).report;
  assert.ok(!selfReport.execution.diagnostics.some(item => item.code === 'candidate-unavailable'), JSON.stringify(selfReport.execution.diagnostics));
});

test('codex review: doubling helper forwarding stays linear', t => {
  let source = pw + "function f0(t) { t.only('x', async () => {}); }\n";
  for (let i = 1; i <= 18; i++) source += `function f${i}(t) { f${i - 1}(t); f${i - 1}(t); }\n`;
  source += "f18(test);\n";
  const started = Date.now();
  scan(t, { 'tests/a.spec.ts': source });
  assert.ok(Date.now() - started < 20_000, `scan took ${Date.now() - started} ms`);
});

test('codex review: a swallowed helper that is the only check in a trailing finally is #3', t => {
  const helpers = "import { expect, type Page } from '@playwright/test';\nexport async function cleanupSaved(page: Page) { await expect(page.locator('.saved')).toBeVisible(); }\n";
  const only = pw + "import { cleanupSaved } from './helpers';\ntest('t', async ({ page }) => {\n  try {\n    await page.goto('/');\n  } finally {\n" +
    "    await cleanupSaved(page).catch(() => {}); // TP\n  }\n});\n";
  expectRows(scan(t, { 'tests/helpers.ts': helpers, 'tests/a.spec.ts': only }).p0('a.spec.ts'), only, '#3');
  const after = pw + "import { cleanupSaved } from './helpers';\ntest('t', async ({ page }) => {\n  try {\n    await expect(page.locator('.done')).toBeVisible();\n  } finally {\n" +
    "    await cleanupSaved(page).catch(() => {}); // FP\n  }\n});\n";
  expectRows(scan(t, { 'tests/helpers.ts': helpers, 'tests/b.spec.ts': after }).p0('b.spec.ts'), after, '#3');
});

test('#4f in page objects: a locator()/getBy*() result is a Locator whatever the unresolved receiver', t => {
  const pom = "import { expect, type Page } from '@playwright/test';\nimport { BasePage } from './base';\nexport class SettingsPage extends BasePage {\n  async check() {\n" +
    "    expect(this.page.locator('.save')).toBeTruthy(); // TP\n    expect(this.page.getByRole('button')).not.toBeNull(); // TP\n" +
    "    expect(await this.page.locator('.x')).toBeTruthy(); // FP\n    expect(this.items.length).toBeTruthy(); // FP\n" +
    "    expect(await this.page.locator('.x').count()).toBeTruthy(); // FP\n  }\n}\n";
  const files = { 'tests/settings.page.ts': pom, 'tests/base.ts': "export class BasePage { constructor(public page: any) {} items: string[] = []; }\n",
    'tests/a.spec.ts': "import { test } from '@playwright/test';\nimport { SettingsPage } from './settings.page';\ntest('t', async ({ page }) => { await new SettingsPage(page).check(); });\n" };
  expectRows(scan(t, files).p0('settings.page.ts'), pom, '#4f');
});

test('#8b: a dropped isEnabled()/isVisible() enforced later by an action or web-first check on the same locator is not reported', t => {
  const spec = pw + "test('t', async ({ page }) => {\n" +
    "  await page.getByRole('button', { name: 'A' }).isEnabled(); // TP\n" +
    "  await page.getByRole('button', { name: 'B' }).isDisabled(); // TP\n" +
    "  await page.getByRole('button', { name: 'C' }).isEnabled(); // FP\n" +
    "  await page.getByRole('button', { name: 'D' }).isVisible(); // FP\n" +
    "  await page.getByRole('button', { name: 'E' }).isHidden(); // TP\n" +
    "  await page.getByRole('button', { name: 'F' }).isEnabled(); // TP\n" +
    "  await page.getByRole('button', { name: 'C' }).click();\n" +
    "  await expect(page.getByRole('button', { name: 'D' })).toBeVisible();\n" +
    "  await page.getByRole('button', { name: 'E' }).click();\n" +
    "  if (Math.random() > 2) await page.getByRole('button', { name: 'F' }).click();\n" +
    "});\n";
  expectRows(scan(t, { 'tests/a.spec.ts': spec }).p0('a.spec.ts'), spec, '#8b');
});

test('#8c: bare Chai expect of a boolean expression in Cypress, and uncalled Playwright matchers', t => {
  const cy = "describe('s', () => {\n  it('t', () => {\n    cy.get('li').then(($els) => {\n" +
    "      expect($els.length === 1); // TP\n      expect(!$els.is(':visible')); // TP\n" +
    "      expect($els.length === 1).to.be.true; // FP\n      expect($els); // FP\n    });\n  });\n});\n";
  expectRows(scan(t, { 'cypress/e2e/a.cy.js': cy }).p0('a.cy.js'), cy, '#8c');
  const spec = pw + "test('t', async ({ page }) => {\n  await expect(page.locator('.a')).toBeVisible; // TP\n" +
    "  expect(page.locator('.b')).not.toBeHidden; // TP\n  await expect(page.locator('.c')).toBeVisible(); // FP\n});\n";
  expectRows(scan(t, { 'tests/u.spec.ts': spec }).p0('u.spec.ts'), spec, '#8c');
});

test('#7: .only in a Cypress spec with exactly one test stays P0 with a note; others have no note', t => {
  const rows = (files, name) => scan(t, files).report.findings.filter(f => f.patternId === '#7' && path.basename(f.file) === name)
    .map(f => [f.line, f.severity, f.disposition, f.triage?.hint ?? null]);
  const note = 'no test is skipped today; any test added to this file later will be skipped';
  const one = "describe('s', () => {\n  it.only('t', () => { cy.visit('/'); cy.get('.a').should('be.visible'); });\n});\n";
  assert.deepEqual(rows({ 'cypress/e2e/one.cy.js': one }, 'one.cy.js'), [[2, 'P0', 'confirmed', note]]);
  const suite = "describe.only('s', () => {\n  it('t', () => { cy.visit('/'); });\n});\n";
  assert.deepEqual(rows({ 'cypress/e2e/suite.cy.js': suite }, 'suite.cy.js'), [[1, 'P0', 'confirmed', note]]);
  const two = "describe('s', () => {\n  it.only('a', () => { cy.visit('/'); });\n  it('b', () => { cy.visit('/'); });\n});\n";
  assert.deepEqual(rows({ 'cypress/e2e/two.cy.js': two }, 'two.cy.js'), [[2, 'P0', 'confirmed', null]]);
  const looped = "describe('s', () => {\n  ['a', 'b'].forEach((name) => {\n    it.only(name, () => { cy.visit('/'); });\n  });\n});\n";
  assert.deepEqual(rows({ 'cypress/e2e/loop.cy.js': looped }, 'loop.cy.js'), [[3, 'P0', 'confirmed', null]]);
  const playwright = pw + "test.only('t', async ({ page }) => { await expect(page).toHaveTitle('x'); });\n";
  assert.deepEqual(rows({ 'tests/one.spec.ts': playwright }, 'one.spec.ts'), [[2, 'P0', 'confirmed', null]]);
});

test('a scan root under an out/, build/ or dist/ directory is analysed; zero analysed files with specs is INCOMPLETE', async t => {
  const fs = await import('node:fs'), os = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'scanner-root-exclusion-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const spec = pw + "test.only('t', async ({ page }) => { expect(page.locator('.a')).toBeTruthy(); });\n";
  const run = root => JSON.parse(spawnSync(process.execPath, [cli, '--scan', root, '--format', 'json', '--fail-on', 'none'], { encoding: 'utf8' }).stdout);
  for (const parent of ['out/h8', 'build', 'dist/nested']) {
    const root = path.join(base, parent, 'stage');
    write(path.join(root, 'package.json'), '{}');
    write(path.join(root, 'tests/a.spec.ts'), spec);
    const report = run(root);
    assert.deepEqual(report.findings.filter(f => f.severity === 'P0').map(f => f.patternId).sort(), ['#4f', '#7'], parent);
    assert.equal(report.files, 1, parent);
  }
  // Inside the scan root, generated-output directories stay excluded; a root
  // whose specs all sit in excluded directories is INCOMPLETE, not clean.
  const only = path.join(base, 'proj');
  write(path.join(only, 'package.json'), '{}');
  write(path.join(only, 'dist/a.spec.js'), spec.replace("import { test, expect } from '@playwright/test';", "const { test, expect } = require('@playwright/test');"));
  const report = run(only);
  assert.equal(report.status, 'INCOMPLETE');
  assert.ok(report.execution.diagnostics.some(d => d.code === 'no-files-analysed'), JSON.stringify(report.execution.diagnostics));
  // Guard: a project with no JavaScript or TypeScript file at all is a missing
  // input (exit 2, no report), not a clean COMPLETE scan.
  const empty = path.join(base, 'empty');
  write(path.join(empty, 'package.json'), '{}');
  write(path.join(empty, 'README.md'), '# none\n');
  const nothing = spawnSync(process.execPath, [cli, '--scan', empty, '--format', 'json', '--fail-on', 'none'], { encoding: 'utf8' });
  assert.equal(nothing.status, 2);
  assert.equal(nothing.stdout, '');
  assert.match(nothing.stderr, /^No JavaScript or TypeScript files found under /);
});
