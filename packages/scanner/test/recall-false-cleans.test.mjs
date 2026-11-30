// SPDX-License-Identifier: Apache-2.0
// Shapes that scanned COMPLETE with exit 0 while a real P0 went unreported:
// each must now be a P0 finding or leave the scan INCOMPLETE, and the
// guard next to it must stay a clean COMPLETE scan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { scan, pw } from './recall-harness.mjs';

function notClean(t, files, label) {
  const { report } = scan(t, files);
  const p0 = report.findings.filter(f => f.severity === 'P0');
  assert.ok(p0.length || report.status === 'INCOMPLETE', `${label}: ${report.status} with no P0`);
  return report;
}
function clean(t, files, label) {
  const { report } = scan(t, files);
  assert.deepEqual(report.findings.filter(f => f.severity === 'P0'), [], label);
  return report;
}
const spec = body => pw + `test('t', async ({ page }) => {\n${body}\n});\n`;
const gate = "if (await page.locator('#b').isEnabled()) {\n";

test('E1: a skip inside a catch swallows the failure even when a throw follows', t => {
  notClean(t, { 'a.spec.ts': spec("try {\n  await expect(page.getByText('Saved')).toBeVisible();\n} catch (e) {\n  test.skip(true, 'flaky');\n  throw e;\n}") }, 'try');
  notClean(t, { 'a.spec.ts': spec("await expect(page.getByText('Saved')).toBeVisible().catch(e => { test.skip(true, 'flaky'); throw e; });") }, 'catch');
  clean(t, { 'a.spec.ts': spec("try {\n  await expect(page.getByText('Saved')).toBeVisible();\n} catch (e) {\n  console.error(e);\n  throw e;\n}") }, 'rethrow guard');
});

test('E2/E3: asserting functions passed by reference, constructed or used as a tag inside a gated helper', t => {
  for (const [label, decl, use] of [
    ['forEach', 'function check(v: string) { expect(v).toBe("z"); }', "['a'].forEach(check);"],
    ['then', 'function check(v: unknown) { expect(v).toBe("z"); }', "Promise.resolve('a').then(check);"],
    ['reviver', 'function check(_k: string, v: unknown) { expect(v).toBe("z"); return v; }', "JSON.parse('[1]', check);"],
    ['new', 'class Check { constructor() { expect(1).toBe(2); } }', 'new Check();'],
    ['tag', 'const check = (s: TemplateStringsArray) => { expect(s.length).toBe(2); };', 'check`x`;'],
  ]) notClean(t, { 'a.spec.ts': pw + `${decl}\nfunction helper() { ${use} }\n` + `test('t', async ({ page }) => {\n${gate}  helper();\n}\n});\n` }, label);
  clean(t, { 'a.spec.ts': pw + "function log(v: string) { console.log(v); }\nfunction helper() { ['a'].forEach(log); }\n" +
    `test('t', async ({ page }) => {\n${gate}  helper();\n}\nawait expect(page).toHaveTitle('x');\n});\n` }, 'quiet reference guard');
});

test('E4: object-literal member reads are proven or left unresolved', t => {
  for (const [label, body] of [
    ['spread', "const o = { row: 'a' };\nconst p = { ...o, name: page.locator('y') };\nexpect(p.name).toBeTruthy();"],
    ['getter', "const p = { get name() { return page.locator('y'); } };\nexpect(p.name).toBeTruthy();"],
    ['computed', "const p = { ['name']: page.locator('y') };\nexpect(p.name).toBeTruthy();"],
    ['alias', "const p = { name: page.locator('y') };\nconst q = p;\nexpect(q.name).toBeTruthy();"],
    ['nested', "const p = { a: { name: page.locator('y') } };\nexpect(p.a.name).toBeTruthy();"],
    ['escape', "const state = { el: null as any };\nconst put = (o: any) => { o.el = page.locator('#x'); };\nput(state);\nexpect(state.el).toBeTruthy();"],
  ]) notClean(t, { 'a.spec.ts': spec(body) }, label);
  const plain = clean(t, { 'a.spec.ts': spec("const state = { el: null as any };\nexpect(state.el).toBeTruthy();") }, 'plain literal guard');
  assert.equal(plain.status, 'COMPLETE');
});

test('E5: an out-of-scope runner import does not hide a spec that imports a local test', t => {
  notClean(t, { 'tests/base.ts': "import { test as base, expect } from '@playwright/test';\nconst test = base.extend({});\nexport default test;\nexport { expect };\n",
    'tests/a.spec.ts': "import { x } from 'nightwatch';\nimport test, { expect } from './base';\ntest.only('t', async ({ page }) => { await page.goto('/'); });\n" }, 'default import');
});

test('E6/E7: destructuring writes, JSON.parse revivers and global overrides are not plain data', t => {
  for (const [label, body] of [
    ['array', "let x: any = 1;\n[x] = [page.locator('a')];\nexpect(x).toBeTruthy();"],
    ['object', "let x: any = null;\n({ x } = { x: page.locator('a') });\nexpect(x).toBeTruthy();"],
    ['reviver', "const x = JSON.parse('\"a\"', (_k, v) => page.locator(v));\nexpect(x).toBeTruthy();"],
    ['global', "(globalThis as any).String = () => page.locator('a');\nconst x = String('a');\nexpect(x).toBeTruthy();"],
  ]) notClean(t, { 'a.spec.ts': spec(body) }, label);
  clean(t, { 'a.spec.ts': spec("const x = JSON.parse('\"a\"');\nexpect(x).toBeTruthy();") }, 'plain JSON guard');
});

test('E8/E9: gates around referenced, object-literal and custom-command assertions', t => {
  notClean(t, { 'a.spec.ts': spec("const check = (s: string) => { expect(s).toBe('Sale'); };\nif (await page.locator('#p').isVisible()) { await page.title().then(check); }") }, 'then ref');
  notClean(t, { 'a.spec.ts': spec("const checks = { verify: async () => { await expect(page.locator('#x')).toHaveText('ok'); } };\nif ((await page.locator('.row').count()) > 0) {\n  await checks.verify();\n}") }, 'object method');
  const cy = body => ({ 'cypress.config.js': 'module.exports = {};', 'cypress/e2e/a.cy.js': `it('t', () => {\n  cy.get('body').then($body => {\n    if ($body.find('.b').length) {\n      ${body}\n    }\n  });\n});\n` });
  notClean(t, cy("cy.get('.b').should('be.visible').and('contain', 'Saved');"), 'and');
  notClean(t, cy("cy.get('.b').assertText('Saved');"), 'unregistered custom command');
  notClean(t, { ...cy("cy.get('.b').then(assertSaved);"), 'cypress/e2e/a.cy.js': "function assertSaved($el) { expect($el.text()).to.contain('Saved'); }\n" + cy("cy.get('.b').then(assertSaved);")['cypress/e2e/a.cy.js'] }, 'then ref');
});

test('E11/E12: test.use in a side-effect import and a directory package.json main', t => {
  notClean(t, { 'a.spec.ts': "import { test, expect } from '@playwright/test';\nimport './setup';\ntest('x', async ({ request }) => {\n  const res = await request.get('/api');\n  expect(res.ok()).toBeTruthy();\n});\n",
    'setup.ts': "import { test } from '@playwright/test';\ntest.use({ request: async ({}, use) => { await use({} as any); } });\n" }, 'side-effect use');
  notClean(t, { 'tests/x.spec.ts': "import { test, expect } from './fx';\ntest('ui', async ({ page }) => {\n  await page.goto('/');\n});\n",
    'tests/fx/package.json': '{"main":"./real.ts"}', 'tests/fx/real.ts': "export const expect = () => ({});\nexport const test = () => {};\n",
    'tests/fx/index.ts': "export { test, expect } from '@playwright/test';\n" }, 'package main');
});
