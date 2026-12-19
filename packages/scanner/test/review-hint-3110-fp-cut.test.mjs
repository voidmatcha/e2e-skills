// SPDX-License-Identifier: Apache-2.0
// 3.11.0 false-positive cuts, measured on 263 adjudicated P0/P1 findings from
// 40 fresh OSS folders. Each shape is listed as a P2 review hint, never
// dropped, and each comes with the true positives of the same sample that
// must stay at their tier (row numbers of that sample in the comments).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { catchHandlers } from '../src/catch-handlers.mjs';
import { conditionalAssertions } from '../src/conditional-assertions.mjs';
import { assertions } from '../src/assertions.mjs';
import { accessibleNames } from '../src/accessible-names.mjs';

const PW = "import { test, expect } from '@playwright/test';\n";
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function scopeOf(files) {
  const entries = Object.entries(files).map(([name, text]) => [`/pinned/${name}`, Buffer.from(text)]);
  const manifest = { schema: 'node-candidate-inventory-v1', complete: true, errors: [],
    root: { canonical: '/pinned', kind: 'directory' },
    projectContext: { complete: true, requested: { kind: 'directory' }, scanRoot: '/pinned', projectRoot: '/pinned' },
    candidates: entries.map(([path, bytes]) => ({ path, identity: { size: String(bytes.length), sha256: digest(bytes) } })) };
  return { scope: createScope({ manifest, sources: new Map(entries) }), entries };
}
const DETECTORS = [catchHandlers, conditionalAssertions, assertions, accessibleNames];
// [line, pattern, severity, hint] for the #3, #4a, #5a and #10c findings of the first file.
function run(files) {
  if (typeof files === 'string') files = { 'case.spec.ts': files };
  const { scope, entries } = scopeOf(files);
  const [filename, bytes] = entries[0];
  return DETECTORS.flatMap(detector => detector(bytes, filename, { scope }).findings)
    .filter(f => ['#3', '#4a', '#5a', '#10c'].includes(f.patternId))
    .map(f => [f.line, f.patternId, f.severity, f.reviewHint?.rule ?? null])
    .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
}
const at = (rows, line) => rows.filter(row => row[0] === line);

test('#5a: a positive null guard after a hard presence assertion is a review hint', () => {
  const rows = run(PW + [
    "test('t', async ({ page }) => {",                                             // 2
    "  const hint = page.locator('.tooltip');",
    '  const bounds = await hint.boundingBox();',
    '  expect(bounds).not.toBeNull();',
    '  if (bounds) {',                                                             // 6 hint (rows 48, 62, 136)
    '    expect(bounds.width).toBeLessThanOrEqual(340);',
    '  }',
    "  const clip = await page.locator('svg').boundingBox();",
    "  const line = await page.locator('p').boundingBox();",                       // 10
    '  expect(clip).not.toBeNull();',
    '  expect(line).not.toBeNull();',
    '  if (clip && line) expect(clip.y).toBeLessThan(line.y + 1);',               // 13 hint (row 49)
    "  const other = await page.locator('q').boundingBox();",
    '  if (other) expect(other.width).toBeLessThan(5);',                           // 15 no prior assertion: P0
    "  const text = await page.locator('h1').textContent();",
    '  expect(text).not.toBeNull();',
    "  if (text) expect(text).toContain('a');",                                    // 18 '' still skips: P0
    "  const late = await page.locator('r').boundingBox();",
    "  if (late) expect(late.width).toBeLessThan(5);",                             // 20 assertion after the gate: P0
    '  expect(late).not.toBeNull();',
    '});',
  ].join('\n'));
  assert.deepEqual(at(rows, 6), [[6, '#5a', 'P2', 'narrowed-after-assertion']]);
  assert.deepEqual(at(rows, 13), [[13, '#5a', 'P2', 'narrowed-after-assertion']]);
  for (const line of [15, 18, 20]) assert.deepEqual(at(rows, line).map(row => row[2]), ['P0'], `line ${line}`);
});

test('#5a: the subject cy.get yields to .then is never empty; $body.find and responses keep P0', () => {
  const rows = run({ 'cypress/e2e/a.cy.js': [
    "it('menu', () => {",                                                          // 1
    "  cy.get('button[aria-label=\"menu\"], .hamburger').then($menu => {",
    '    if ($menu.length > 0) {',                                                 // 3 hint (row 75)
    '      cy.wrap($menu).click();',
    "      cy.get('.menu').should('be.visible');",
    '    }',
    '  });',
    "  cy.get('.card').first().then(($card) => {",
    '    if ($card.length) {',                                                     // 9 hint (row 96)
    "      expect($card.css('border-radius')).to.equal('4px');",
    '    }',
    '  });',
    '});',
    "it('loading', () => {",                                                       // 14
    "  cy.get('body').then(($body) => {",
    "    if ($body.find('.spinner').length > 0) {",                                // 16 P0 (rows 73, 87)
    "      cy.get('.spinner').should('be.visible');",
    '    }',
    "    const $coupon = $body.find('input[name=\"coupon\"]');",
    '    if ($coupon.length > 0) {',                                               // 20 P0 (row 183)
    "      cy.contains(/discount/i).should('be.visible');",
    '    }',
    '  });',
    "  cy.request('/api/campaigns').then((response) => {",
    '    if (response.body.data.length > 0) {',                                    // 25 P0 (row 190)
    "      expect(response.body.data[0].name).to.equal('a');",
    '    }',
    '  });',
    "  cy.get('.row').filter('.active').then(($rows) => {",
    '    if ($rows.length > 0) {',                                                 // 30 P0: .filter can yield nothing
    "      expect($rows.text()).to.contain('a');",
    '    }',
    '  });',
    '  cy.window().then((win) => {',
    "    const lcp = win.performance.getEntriesByType('largest-contentful-paint');",
    '    if (lcp.length > 0) {',                                                   // 36 P0 (row 78)
    '      expect(lcp[0].startTime).to.be.lessThan(2500);',
    '    }',
    '  });',
    '});',
  ].join('\n') });
  assert.deepEqual(at(rows, 3), [[3, '#5a', 'P2', 'cypress-query-subject']]);
  assert.deepEqual(at(rows, 9), [[9, '#5a', 'P2', 'cypress-query-subject']]);
  for (const line of [16, 20, 25, 30, 36]) assert.deepEqual(at(rows, line).map(row => row[2]), ['P0'], `line ${line}`);
});

test('#3: a swallowed isVisible that only gates an optional click is a review hint', () => {
  const rows = run(PW + [
    "test('t', async ({ page }) => {",                                             // 2
    "  const yes = page.getByRole('button', { name: 'Yes' });",
    '  const yesVisible = await yes.isVisible().catch(() => false);',             // 4 hint (rows 4, 5)
    '  if (yesVisible) {',
    '    await yes.click();',
    '    await page.waitForTimeout(500);',
    '  }',
    "  const box = page.locator('.el-message-box');",
    '  if (await box.isVisible().catch(() => false)) {',                          // 10 hint (rows 34, 35)
    "    await box.getByRole('button', { name: 'OK', exact: true }).click();",
    '  }',
    "  await expect(page.getByText('Published')).toBeVisible();",
    '});',
  ].join('\n'));
  assert.deepEqual(at(rows, 4), [[4, '#3', 'P2', 'optional-click']]);
  assert.deepEqual(at(rows, 10), [[10, '#3', 'P2', 'optional-click']]);
});

test('#3: negated reads, exits, fallbacks and reads used twice keep P0 (rows 99, 100, 103, 104, 106)', () => {
  const rows = run(PW + [
    'async function open(page, candidates) {',                                     // 2
    '  let clicked = false;',
    '  for (const candidate of candidates) {',
    '    const visible = await candidate.isVisible().catch(() => false);',        // 5 negated + continue
    '    if (!visible) continue;',
    '    await candidate.click();',
    '    clicked = true;',
    '  }',
    "  const modal = await page.locator('#email').isVisible().catch(() => false);", // 10 replacement navigation
    "  if (!clicked || !modal) await page.goto('/?auth=login');",
    '}',
    "test('t', async ({ page }) => {",                                             // 13
    "  const heading = page.getByText('Check in');",
    '  const landed = await heading.isVisible().catch(() => false);',             // 15 negated
    '  if (!landed) await page.reload();',
    "  const tab = page.locator('[data-testid=tab]').first();",
    "  const poll = async () => { if (await tab.isVisible().catch(() => false)) return 'tab'; return 'none'; };", // 18 return
    "  const menu = page.locator('.menu');",
    '  const shown = await menu.isVisible().catch(() => false);',                 // 20 read twice
    '  if (shown) await menu.click();',
    "  test.info().annotations.push({ type: 'menu', description: String(shown) });",
    "  const banner = page.locator('.banner');",
    '  if (await banner.isVisible().catch(() => false)) {',                       // 24 asserts in the branch
    '    await banner.click();',
    "    await expect(page.locator('.done')).toBeVisible();",
    '  }',
    '  await poll();',
    '});',
  ].join('\n'));
  for (const line of [5, 10, 15, 18, 20, 24]) assert.deepEqual(at(rows, line).filter(row => row[1] === '#3').map(row => row[2]), ['P0'], `line ${line}`);
});

test('#4a: >= 0 on a value not proven nonnegative is a review hint; counts, lengths and sizes keep P0', () => {
  const rows = run(PW + [
    "test('t', async ({ page }) => {",                                             // 2
    '  const view = await readView(page);',
    '  expect(view.players.host.score).toBeGreaterThanOrEqual(0);',               // 4 hint (rows 121, 122)
    "  const x = async (selector: string) => (await page.locator(selector).boundingBox())?.x ?? -1;",
    "  const logo = await x('.logo');",
    '  expect(logo).toBeGreaterThanOrEqual(0);',                                  // 7 hint (row 47)
    "  const items = await page.locator('li').all();",
    '  expect(items.length).toBeGreaterThanOrEqual(0);',                          // 9 P0
    "  const box = await page.locator('li').boundingBox();",
    '  expect(box!.width).toBeGreaterThanOrEqual(0);',                            // 11 P0
    "  const vendors = await page.locator('.vendor').count();",
    '  expect(vendors).toBeGreaterThanOrEqual(0);',                               // 13 P0 confirmed (row 195)
    '  expect(Math.abs(view.delta)).toBeGreaterThanOrEqual(0);',                  // 14 P0
    '  const startedAt = Date.now();',
    '  const latencyMs = Date.now() - startedAt;',
    '  expect(latencyMs).toBeGreaterThanOrEqual(0);',                             // 17 P0: elapsed time
    '  expect(view.recording.durationMs).toBeGreaterThanOrEqual(0);',             // 18 P0: a duration
    "  const top = await page.locator('.pill').evaluate(el => el.getBoundingClientRect().top - 10);",
    '  expect(top).toBeGreaterThanOrEqual(0);',                                   // 20 hint (rows 45, 138)
    '});',
    'async function readView(page) { return page.evaluate(() => (window as any).view); }',
  ].join('\n'));
  assert.deepEqual(at(rows, 4), [[4, '#4a', 'P2', 'unproven-nonnegative']]);
  assert.deepEqual(at(rows, 7), [[7, '#4a', 'P2', 'unproven-nonnegative']]);
  assert.deepEqual(at(rows, 20), [[20, '#4a', 'P2', 'unproven-nonnegative']]);
  for (const line of [9, 11, 13, 14, 17, 18]) assert.deepEqual(at(rows, line).map(row => row.slice(1, 3)), [['#4a', 'P0']], `line ${line}`);
});

test('#10c: a multi-word literal Playwright name is a review hint; one-word, regex and dynamic names stay P1', () => {
  const rows = run(PW + [
    "test('t', async ({ page }) => {",                                             // 2
    "  await page.getByRole('button', { name: 'Cerrar sesión' }).click();",       // 3 hint (row 252)
    "  await page.getByRole('link', { name: 'Pedreiro (2/3)' }).click();",        // 4 hint (row 212)
    "  await expect(page.getByRole('button', { name: 'Tareas' })).toBeVisible();", // 5 P1 (row 210)
    "  await page.getByRole('option', { name: /Português/ }).click();",           // 6 P1
    '  const label = String(Date.now());',
    '  await page.getByRole("button", { name: label }).click();',                  // 8 P1
    "  await page.getByRole('button', { name: `Send ${label}` }).click();",        // 9 P1: template with a value
    "  await page.getByRole('button', { name: 'Create VPC' }).click();",          // 10 P1: 'Create VPC subnet' contains it
    "  await page.getByRole('button', { name: 'Create  VPC subnet' }).click();",  // 11 hint
    '});',
  ].join('\n'));
  assert.deepEqual(rows.filter(row => row[1] === '#10c'), [
    [3, '#10c', 'P2', 'multi-word-name'], [4, '#10c', 'P2', 'multi-word-name'],
    [5, '#10c', 'P1', null], [6, '#10c', 'P1', null], [8, '#10c', 'P1', null], [9, '#10c', 'P1', null],
    [10, '#10c', 'P1', null], [11, '#10c', 'P2', 'multi-word-name']]);
});

test('#5a: a gate on values the test owns is a review hint', () => {
  const rows = run(PW + [
    "import portals from './portals.json';",                                       // 2
    "import { LANGUAGES } from './languages';",
    'async function play(page, { wrongFirst = true } = {}) {',                     // 4 helper option (row 17)
    '  if (wrongFirst) {',                                                         // 5 hint
    "    await expect(page.getByText('Clue 2')).toBeVisible();",
    '  }',
    '}',
    'for (const language of LANGUAGES) {',                                         // 9
    "  test(`files ${language}`, async ({ page }) => {",
    "    const cases = [{ title: 'A', picture: true, owner: await page.title() }, { title: 'B', picture: false }];",
    '    for (const item of cases) {',
    "      if (item.title === 'stop') break;",
    '      if (item.picture) {',                                                   // 14 hint: only the literal field is read (row 54)
    "        await expect(page.locator('img')).toBeVisible();",
    '      }',
    '    }',
    "    if (language === 'es') {",                                                // 18 hint (row 39)
    "      await expect(page.getByText('Listo')).toBeVisible();",
    '    }',
    "    const portal = portals.list.find((entry) => entry.name === 'staging');",
    '    if (portal) {',                                                           // 22 hint (row 175)
    "      await expect(page.getByText(portal.url)).toBeVisible();",
    '    } else {',
    "      console.log('no portal');",
    '    }',
    '    await play(page);',
    '  });',
    '}',
  ].join('\n'));
  for (const line of [5, 14, 18, 22]) assert.deepEqual(at(rows, line), [[line, '#5a', 'P2', 'test-data-gate']], `line ${line}`);
  const cypress = run({ 'cypress/support/commands.js': [
    "Cypress.Commands.add('pickStatus', (status) => {",                           // 1 custom command parameter (row 15)
    "  if (status.toLowerCase() !== 'lease signed') {",                            // 2 hint
    "    cy.get('.substatus').should('be.visible');",
    '  }',
    '});',
  ].join('\n'), 'cypress/e2e/a.cy.js': "it('t', () => { cy.pickStatus('Approved'); cy.get('h1').should('be.visible'); });" });
  assert.deepEqual(at(cypress, 2), [[2, '#5a', 'P2', 'test-data-gate']]);
});

test('#5a: a gate on page, callback or handler state keeps P0 (rows 23, 25, 71, 72, 108, 190)', () => {
  const rows = run(PW + [
    'function expectLockstep(frames: { panel: number | null }[]) {',               // 2 rows a helper receives
    '  for (const frame of frames) {',
    '    if (frame.panel !== null) expect(frame.panel).toBeLessThan(2);',         // 4 P0
    '  }',
    '}',
    'async function check(page, open: boolean) {',                                 // 7
    "  if (open) await expect(page.getByRole('dialog')).toBeVisible();",          // 8 P2: the call site decides
    '}',
    "test('t', async ({ page }, testInfo) => {",                                   // 10
    "  const card = await page.evaluate(() => (window as any).store.card);",
    "  if (card.owner === 'me') await expect(page.getByText('Mine')).toBeVisible();", // 12 P0: awaited read (rows 25, 26)
    "  const rows = [{ name: 'a', count: await page.locator('li').count() }];",
    '  for (const row of rows) {',
    '    if (row.count > 0) await expect(page.locator(\'li\').first()).toBeVisible();', // 15 P0: page field of a row
    '  }',
    "  if (testInfo.retry === 0) await expect(page.getByText('fresh')).toBeVisible();", // 17 P0: fixture
    "  const phone = onPhone(page);",
    "  if (phone) await expect(page.getByText('menu')).toBeVisible();",           // 19 P0: a call with page (row 23)
    '  let seen = false;',
    "  page.on('dialog', () => { seen = true; });",
    "  if (seen) await expect(page.getByText('done')).toBeVisible();",            // 22 P0: let written by a handler
    "  const visible = await page.getByText('x').isVisible();",
    '  await check(page, visible);',
    '  expectLockstep(await page.evaluate(() => (window as any).frames));',
    '});',
    'function onPhone(page) { return page.viewportSize()!.width < 500; }',
  ].join('\n'));
  for (const line of [4, 12, 15, 17, 19, 22]) assert.deepEqual(at(rows, line).filter(row => row[1] === '#5a').map(row => row[2]), ['P0'], `line ${line}`);
  const cypress = run({ 'cypress/e2e/c.cy.js': [
    "it('each', () => {",
    "  cy.get('.item').each(($el, index) => {",
    '    if (index >= 1) {',                                                       // 3 P0: .each index (row 7)
    "      cy.wrap($el).should('be.visible');",
    '    }',
    '  });',
    "  cy.get('body').then(($body) => {",
    "    if ($body.text().includes('Pricing')) {",                                // 8 P0 (row 72)
    "      cy.contains('Pricing').should('be.visible');",
    '    }',
    '  });',
    '});',
  ].join('\n') });
  for (const line of [3, 8]) assert.deepEqual(at(cypress, line).filter(row => row[1] === '#5a').map(row => row[2]), ['P0'], `cypress line ${line}`);
});
