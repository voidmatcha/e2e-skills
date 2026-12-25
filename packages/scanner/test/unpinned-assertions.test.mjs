// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const cli = new URL('../src/cli.mjs', import.meta.url).pathname;
function scan(t, text) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unpinned-assertions-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'a.spec.ts'), text);
  const run = spawnSync(process.execPath, [cli, '--scan', root, '--fail-on', 'none'], { encoding: 'utf8', timeout: 60000 });
  const report = JSON.parse(run.stdout);
  return { report, on: line => report.findings.filter(item => item.line === line).map(item => [item.patternId, item.severity, item.disposition]) };
}
const missing = "import { test, expect } from './missing-fixtures';\n";
const inTest = (body, head = missing) => `${head}test('t', async ({ page, loginPage }) => {\n${body}\n});\n`;

for (const [body, id, severity] of [
  ["expect(await page.locator('.a')).not.toBeNull();", '#4f', 'P0'],
  ["expect(await page.locator('.a').first()).toBeTruthy();", '#4f', 'P0'],
  ["expect(page.getByRole('row').filter({ hasText: 'x' }).nth(1)).toBeDefined();", '#4f', 'P0'],
  ["expect(page.locator('.a')).not.toBeVisible;", '#8c', 'P0'],
  ["expect(await page.title()).toBe;", '#8c', 'P0'],
  ["expect(page.getByText('a')).toBeVisible();", '#15', 'P1'],
  ["expect(page).toHaveURL('/done');", '#15', 'P1'],
]) test(`an undecided owner still lists ${body}`, t => {
  const { report, on } = scan(t, inTest(body));
  assert.deepEqual(on(3), [[id, severity, 'candidate']], JSON.stringify(report.findings));
  // The open question about the fixture stays open.
  assert.equal(report.status, 'INCOMPLETE');
});

test('a mutable page and a test made by a factory are covered too', t => {
  const mutable = scan(t, "import { test, expect } from '@playwright/test';\nlet page;\ntest.beforeAll(async ({ browser }) => { page = await browser.newPage(); });\n" +
    "test('t', async () => {\n  expect(await page.locator('.a')).not.toBeNull();\n});\n");
  assert.deepEqual(mutable.on(5).map(item => item[0]), ['#4f']);
  const factory = scan(t, "import { expect, getTest } from 'playwright/fixtures';\nconst test = getTest();\ntest('t', async ({ page }) => {\n  expect(page.getByTestId('a')).toBeVisible();\n});\n");
  assert.deepEqual(factory.on(4).map(item => item[0]), ['#15']);
});

for (const body of [
  // Awaited, or a value that can really be false or null.
  "await expect(page.getByText('a')).toBeVisible();",
  "expect(await page.locator('.a').isVisible()).toBeTruthy();",
  "expect(await page.locator('.a').textContent()).not.toBeNull();",
  "expect(await page.locator('.a').elementHandle()).toBeTruthy();",
  "expect(await page.locator('.a').all()).toBeTruthy();",
  "expect(await page.$('.a')).toBeTruthy();",
  // A result that is kept is not discarded.
  "const shown = expect(page.getByText('a')).toBeVisible(); await shown;",
  "await Promise.all([expect(page.getByText('a')).toBeVisible()]);",
  // Not a matcher.
  'expect(page).custom;',
  // A receiver that nothing ties to a page.
  "expect(store.locator('a')).toBeTruthy();",
]) test(`guard: ${body}`, t => {
  const { report, on } = scan(t, inTest(body));
  assert.deepEqual(on(3).filter(item => ['#4f', '#8c', '#15'].includes(item[0])), [], JSON.stringify(report.findings));
});

test('guard: other runners, a local expect and a local page object are left alone', t => {
  for (const head of [
    "import { test, expect } from 'vitest';\nimport { page } from './browser';\n",
    "import { test } from './missing-fixtures';\nimport { expect } from 'chai';\n",
    "import { test } from './missing-fixtures';\nconst expect = value => ({ toBeTruthy() { if (!value.ok) throw new Error('x'); } });\n",
    "import { test } from './missing-fixtures';\n",
  ]) {
    const { on } = scan(t, `${head}test('t', async ({ page }) => {\n  expect(page.locator('.a')).toBeTruthy();\n});\n`);
    assert.deepEqual(on(head.split('\n').length + 1).filter(item => item[0] === '#4f'), [], head);
  }
  const { on } = scan(t, `${missing}const page = { locator() { return null; } };\ntest('t', () => {\n  expect(page.locator('.a')).toBeTruthy();\n});\n`);
  assert.deepEqual(on(4).filter(item => item[0] === '#4f'), []);
});

test('guard: a proven site is reported once and JUSTIFIED still works', t => {
  const proven = scan(t, inTest("expect(page.locator('.a')).toBeTruthy();", "import { test, expect } from '@playwright/test';\n"));
  assert.equal(proven.on(3).filter(item => item[0] === '#4f').length, 1);
  const kept = scan(t, inTest("// JUSTIFIED: the matcher is patched in the fixture\nexpect(page.locator('.a')).toBeTruthy();"));
  assert.deepEqual(kept.on(4).map(item => item[2]), ['justified-review']);
});

test('guard: a parameter, a patched page and an awaited untyped member are not claimed', t => {
  const ids = (text, line) => scan(t, missing + text).on(line).map(item => item[0]).filter(id => ['#4f', '#15'].includes(id));
  assert.deepEqual(ids("export function a(page) {\n  expect(page.locator('.a')).toBeTruthy();\n}\n", 3), []);
  assert.deepEqual(ids("interface Page { locator(name: string): string | null }\nexport function a(page: Page) {\n  expect(page.locator('.a')).not.toBeNull();\n}\n", 4), []);
  assert.deepEqual(ids("let page;\ntest('t', async () => {\n  page.locator = () => null;\n  expect(await page.locator('.a')).toBeTruthy();\n});\n", 5), []);
  assert.deepEqual(ids("export class A { page: any;\n  async a() {\n    expect(await this.page.locator('.a')).toBeTruthy();\n  }\n}\n", 4), []);
});

test('guard: a page object or a local factory may name its methods like Playwright', t => {
  const { on } = scan(t, `${missing}class SettingsPage { constructor(page) { this.page = page; } async getByLabel(label) { return this.page.getByLabel(label).getAttribute('value'); } }
function makePage() { return { locator() { return null; } }; }
test('t', async ({ page }) => {
  const settingsPage = new SettingsPage(page), fakePage = makePage();
  expect(await settingsPage.getByLabel('Name')).toBeTruthy();
  expect(fakePage.locator('.a')).toBeTruthy();
});
`);
  assert.deepEqual([...on(6), ...on(7)].filter(item => item[0] === '#4f'), []);
});

test('a page made by a synchronous call is another library, not a Playwright page', t => {
  const source = make => `import { test, expect } from './missing';
import { render } from './render';
test('a', async ({ browser }) => {
  const page = ${make};
  expect(page.getByText('Hello')).toBeTruthy();
  expect(page.getByText('Hello')).toBeVisible();
});`;
  const ids = make => { const { on } = scan(t, source(make)); return on(5).map(item => item[0]); }; // line 6 (#15) belongs to review-candidates
  assert.deepEqual(ids('render()'), []);
  assert.deepEqual(ids('await render()'), ['#4f']);
});

test('an expect that is proven not to be Playwright is left alone', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unpinned-owner-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'sync-expect.ts'), 'export function expect(value: unknown) { return { toBeVisible() {}, toBeTruthy() {} }; }\n');
  fs.writeFileSync(path.join(root, 'a.spec.ts'), "import { test } from './missing-fixtures';\nimport { expect } from './sync-expect';\n" +
    "test('t', async ({ page }) => {\n  expect(page.getByText('a')).toBeVisible();\n  expect(page.getByText('a')).toBeTruthy();\n});\n");
  const run = spawnSync(process.execPath, [cli, '--scan', root, '--fail-on', 'none'], { encoding: 'utf8', timeout: 60000 });
  assert.deepEqual(JSON.parse(run.stdout).findings.filter(item => item.file.endsWith('a.spec.ts')), []);
});
test('a page object assigned in a hook is not a page, an opened page is', t => {
  const body = value => `${missing}let mainPage;\ntest.beforeEach(async ({ browser, page }) => { mainPage = ${value}; });\ntest('t', async () => {\nexpect(mainPage.getByText('a')).toBeTruthy();\n});\n`;
  assert.deepEqual(scan(t, body('new MainPage(page)')).on(5), []);
  assert.deepEqual(scan(t, body('await browser.newPage()')).on(5), [['#4f', 'P0', 'candidate']]);
});
