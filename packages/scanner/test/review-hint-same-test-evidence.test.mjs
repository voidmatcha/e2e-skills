// SPDX-License-Identifier: Apache-2.0
// Review hints that need evidence from the same test or handler. Each comes
// with the look-alikes that must keep their tier.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { collections } from '../src/collections.mjs';
import { controlFlow } from '../src/control-flow.mjs';

const PW = "import { test, expect } from '@playwright/test';\n";
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function run(text, name = 'case.spec.ts') {
  const file = `/pinned/${name}`, bytes = Buffer.from(text);
  const manifest = { schema: 'node-candidate-inventory-v1', complete: true, errors: [], root: { canonical: '/pinned', kind: 'directory' },
    projectContext: { complete: true, requested: { kind: 'directory' }, scanRoot: '/pinned', projectRoot: '/pinned' },
    candidates: [{ path: file, identity: { size: String(bytes.length), sha256: digest(bytes) } }] };
  const scope = createScope({ manifest, sources: new Map([[file, bytes]]) });
  return [collections, controlFlow].flatMap(detector => detector(bytes, file, { scope }).findings);
}
const hints = (text, pattern, name) => run(text, name).filter(f => f.patternId === pattern).map(f => [f.severity, f.reviewHint?.rule ?? null]);
const inTest = body => `${PW}test('t', async ({ page }) => {\n${body}\n});`;
const SHOWN = [['P2', 'shown-in-same-test']], KEPT = [['P1', null]];

test('#4i: an always-run step on the same locator in the same test is evidence', () => {
  const gone = "const d = page.getByRole('dialog');\n";
  for (const body of [
    `${gone}await expect(d).toBeVisible();\nawait expect(d).toBeHidden();`,
    `${gone}await expect(d).toHaveCount(0);\nawait page.reload();\nawait expect(d).toBeVisible();`,
    `${gone}await d.getByRole('button').click();\nawait expect(d).toBeHidden();`,
    `${gone}const title = d.getByRole('heading');\nawait expect(title).toHaveText('x');\nawait expect(d).toBeHidden();`,
    `${gone}await test.step('open', async () => { await expect(d).toBeVisible(); });\nawait expect(d).toBeHidden();`,
    `${gone}await d.waitFor();\nawait expect(d).toBeHidden();`,
    `${gone}await expect(d).toHaveCount(2);\nawait expect(d).toHaveCount(0);`,
    "await page.locator('.a').click();\nawait expect(page.locator('.a')).toBeHidden();",
  ]) assert.deepEqual(hints(inTest(body), '#4i'), SHOWN, body);
});
test('#4i: a step that may not run, or names another locator, is not evidence', () => {
  const gone = "const d = page.getByRole('dialog');\n";
  for (const body of [
    `${gone}await expect(d).toBeHidden();`,
    `${gone}if (x) await expect(d).toBeVisible();\nawait expect(d).toBeHidden();`,
    `${gone}for (const r of rows) await d.click();\nawait expect(d).toBeHidden();`,
    `${gone}try { await d.click(); } catch {}\nawait expect(d).toBeHidden();`,
    `${gone}await d.click().catch(() => {});\nawait expect(d).toBeHidden();`,
    `${gone}expect(d).toBeVisible();\nawait expect(d).toBeHidden();`,
    `${gone}await d.or(page.locator('b')).click();\nawait expect(d).toBeHidden();`,
    `${gone}await d.waitFor({ state: 'hidden' });\nawait expect(d).toBeHidden();`,
    `${gone}await expect(d).toBeVisible({ visible: false });\nawait expect(d).toBeHidden();`,
    "await page.locator('.b').click();\nawait expect(page.locator('.a')).toBeHidden();",
    "await page.locator('.ab').click();\nawait expect(page.locator('.a')).toBeHidden();",
  ]) assert.deepEqual(hints(inTest(body), '#4i'), KEPT, body);
  const other = `${PW}const open = page => page.locator('.a').click();\ntest('a', async ({ page }) => { await page.locator('.a').click(); });\n` +
    "test('b', async ({ page }) => { await expect(page.locator('.a')).toBeHidden(); });";
  assert.deepEqual(hints(other, '#4i'), KEPT);
});
test('#4i: Cypress chains follow the same rule', () => {
  const cy = body => `describe('d', () => { it('t', () => {\n${body}\n}); });`;
  for (const body of ["cy.get('.a').click();\ncy.get('.a').should('not.exist');", "cy.get('.a').should('be.visible');\ncy.get('.a').should('not.exist');",
    "cy.get('.a').find('b').click();\ncy.get('.a').should('not.exist');"])
    assert.deepEqual(hints(cy(body), '#4i', 'case.cy.ts'), SHOWN, body);
  for (const body of ["cy.get('.a').should('not.exist');", "cy.get('.b').click();\ncy.get('.a').should('not.exist');",
    "cy.get('.a').should('have.length', 0);\ncy.get('.a').should('not.exist');"])
    assert.deepEqual(hints(cy(body), '#4i', 'case.cy.ts'), KEPT, body);
});
test('#3b: only a handler that names every error it ignores is a hint', () => {
  const on = body => hints(`Cypress.on('uncaught:exception', err => { ${body} });`, '#3b', 'support.ts');
  for (const body of ["if (err.message.includes('ResizeObserver loop')) return false;", "if (err && Cypress._.includes(err.message, 'ResizeObserver loop')) { return false; }",
    "if (/firebase/i.test(err.message) || /auth\\//i.test(err.message)) { return false; } return undefined;"])
    assert.deepEqual(on(body), [['P2', 'named-exception']], body);
  for (const body of ['return false;', "if (!err.message.includes('ResizeObserver')) return false;", "if (err.message.includes('')) return false;",
    "if (err.message.includes('known') || true) return false;", "if (/.*/.test(err.message)) return false;", "if (ready) return false;",
    "if (err.message.includes('known')) return false; return false;", "if (err.message.includes('known')) return false; else return false;"])
    assert.deepEqual(on(body), [['P0', null]], body);
});
const P0 = [['P0', null]];
const on = handler => `Cypress.on('uncaught:exception', ${handler});`;
test('#3b: a returned negated match and an alias of the error text name the error', () => {
  for (const handler of [
    "err => !err.message.includes('ResizeObserver')",
    "err => { return !err.message.includes('ResizeObserver') && !/NEXT_REDIRECT/.test(err.message); }",
    "err => { const text = err.toString(); if (text.includes('ResizeObserver')) { return false; } }",
  ]) assert.deepEqual(hints(on(handler), '#3b', 'e2e.cy.js'), [['P2', 'named-exception']], handler);
  for (const handler of [
    "err => err.message.includes('ResizeObserver')",
    "err => !err.message.includes('ResizeObserver') || !err.message.includes('chunk')",
    "err => !err.message.includes('a')",
    "err => { let text = err.toString(); text = 'ResizeObserver'; if (text.includes('ResizeObserver')) { return false; } }",
    "err => { const text = document.title; if (text.includes('ResizeObserver')) { return false; } }",
  ]) assert.deepEqual(hints(on(handler), '#3b', 'e2e.cy.js'), P0, handler);
});


// Counterexamples from review: each of these can pass with a broken product.
test('#4i: a different target, scope or a step that proves no match keeps P1', () => {
  const rows = "const rows = page.locator('.row');\n", gone = 'await expect(rows).toBeHidden();';
  for (const body of [
    "await expect(page.locator('.nav .item')).toHaveCount(1);\nawait expect(page.locator('.nav.item')).toBeHidden();",
    'await expect(page.getByText(/Order  ID/)).toBeVisible();\nawait expect(page.getByText(/Order ID/)).toBeHidden();',
    "const selectors = { row: '.a' };\nawait expect(page.locator(selectors.row)).toBeVisible();\nselectors.row = '.row';\nawait expect(page.locator(selectors.row)).toBeHidden();",
    `${rows}await test.step('open', async step => { step.skip(page.url().includes('/empty')); await rows.click(); });\n${gone}`,
    "const names = ['Alice', 'Bob'];\nawait page.getByText(names[0]).click();\nnames.shift();\nawait expect(page.getByText(names[0])).toBeHidden();",
    "const names = ['Alice', 'Bob'];\nawait page.getByText(names.at(0)).click();\nnames.shift();\nawait expect(page.getByText(names.at(0))).toBeHidden();",
    `${rows}await rows.nth(await rows.count() - 1).click();\nawait expect(rows.nth(await rows.count() - 1)).toBeHidden();`,
    `${rows}if (!await rows.count()) return expect(rows).toHaveCount(0);\nawait rows.first().click();`,
    `${rows}if (!await rows.count()) { return await expect(rows).toHaveCount(0); }\nawait rows.first().click();`,
    `${rows}const expected = ['Bill'];\nexpected.splice(0, 1);\nawait expect(rows).toHaveText(expected);\n${gone}`,
    `${rows}test.step('show', async () => { await expect(rows).toHaveCount(1); });\n${gone}`,
    `${rows}expect(async () => { await expect(rows).toHaveCount(1); }).toPass();\n${gone}`,
    `${rows}await expect(rows).toHaveText([]);\n${gone}`,
    `${rows}await expect(rows).toHaveText(names);\n${gone}`,
    `${rows}await expect(rows).toBeDefined();\n${gone}`,
    `${rows}${gone}\nif (await page.locator('.b').isVisible()) return;\nawait expect(rows).toBeVisible();`,
    `${rows}${gone}\nawait test.step('s', async () => { if (await page.locator('.b').isVisible()) return; await expect(rows).toBeVisible(); });`,
    `${rows}const gone = { state: 'hidden' };\nawait rows.waitFor(gone);\n${gone}`,
    `${rows}const gone = { visible: false };\nawait expect(rows).toBeVisible(gone);\n${gone}`,
  ]) assert.deepEqual(hints(inTest(body), '#4i'), KEPT, body);
  const cy = body => `describe('d', () => { it('t', () => {\n${body}\n}); });`;
  const scoped = cy("cy.get('#left').within(() => { cy.get('.item').should('have.length', 1); });\ncy.get('#right').within(() => { cy.get('.item').first().click(); });\n" +
    "cy.get('#empty').within(() => { cy.get('.item').should('not.exist'); });");
  assert.deepEqual(hints(scoped, '#4i', 'case.cy.ts'), KEPT);
  for (const body of ["(cy.get('.missing')).should('not.exist');", "cy.get('#login').click();\ncy.origin('https://idp.example.com', () => { cy.get('#login').should('not.exist'); });"])
    assert.deepEqual(hints(cy(body), '#4i', 'case.cy.ts'), KEPT, body);
  for (const check of ["should('have.length.lessThan', 2)", "its('length').should('eq', 0)", "should('satisfy', $el => $el.length <= 1)", "should('not.have.class', 'x')", "should(check)"])
    assert.deepEqual(hints(cy(`cy.get('.typo').${check};\ncy.get('.typo').should('not.exist');`), '#4i', 'case.cy.ts'), KEPT, check);
});
test('#3b: a pattern or text that matches every error names none', () => {
  for (const condition of ["err.message.match('ResizeObserver|')", "err.message.match('^.*$')", '/\\w\\w\\w/.test(err.message)',
    "err.toString().includes('Error')", "err.message.includes('The following error originated from your application code')",
    "err.message.includes('application code')", "err.stack?.includes('/src/')", "err.stack.includes('/src/checkout')", '/following error/i.test(err.message)', '/not from Cypress\\./i.test(err.message)', "err.message.includes('originated from')"])
    assert.deepEqual(hints(on(`err => { if (${condition}) return false; }`), '#3b', 'e2e.cy.js'), P0, condition);
});
