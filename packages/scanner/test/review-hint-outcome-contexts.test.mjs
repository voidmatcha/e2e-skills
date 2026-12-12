// SPDX-License-Identifier: Apache-2.0
// #3 and #5a review hints for contexts that cannot decide the scenario's own
// outcome (oss-prepr round 5/6 false-positive shapes a-f), and the guards that
// keep the runtime-verified real false greens of the same sweeps at P0.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createScope } from '../src/scope.mjs';
import { catchHandlers } from '../src/catch-handlers.mjs';
import { conditionalAssertions } from '../src/conditional-assertions.mjs';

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
// [line, pattern, severity, hint] for every #3/#5a finding of the first file.
function run(files) {
  if (typeof files === 'string') files = { 'case.spec.ts': files };
  const { scope, entries } = scopeOf(files);
  const [filename, bytes] = entries[0];
  return [...catchHandlers(bytes, filename, { scope }).findings, ...conditionalAssertions(bytes, filename, { scope }).findings]
    .filter(f => ['#3', '#5a'].includes(f.patternId))
    .map(f => [f.line, f.patternId, f.severity, f.reviewHint?.rule ?? null])
    .sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
}
const p0 = rows => rows.filter(row => row[2] === 'P0').map(row => row.slice(0, 2));

test('(a) cleanup in an after-hook is a review hint; an outcome check there keeps P0', () => {
  const rows = run(PW + [
    'let created;',                                                                // 2
    'test.afterEach(async ({ page, request }) => {',                               // 3
    "  await page.goto('about:blank').catch(() => undefined);",                   // 4 cleanup catch, later expect
    '  if (created) {',                                                            // 5 cleanup verifies its own call
    '    const deleted = await request.delete(`/api/items/${created}`);',
    '    expect(deleted.ok()).toBe(true);',
    '  }',
    "  await expect(page).toHaveURL('about:blank');",
    '});',                                                                         // 10
    'test.afterEach(async ({ page }, testInfo) => {',                              // 11
    "  if (!testInfo.annotations.length) expect(page.url()).not.toContain('/error');", // 12 outcome check on test state
    "  await expect(page.getByRole('alert')).toBeHidden().catch(() => {});",     // 13 swallows an assertion
    '});',
    "test('t', async ({ page }) => { await expect(page).toHaveTitle('a'); });",
  ].join('\n'));
  assert.deepEqual(rows.filter(row => row[0] === 4 || row[0] === 5), [[4, '#3', 'P2', 'after-hook-cleanup'], [5, '#5a', 'P2', 'after-hook-cleanup']]);
  assert.deepEqual(p0(rows), [[12, '#5a'], [13, '#3']]);
});

test('(a) Cypress after hooks follow the same rule', () => {
  const rows = run({ 'cypress/e2e/a.cy.js': [
    "afterEach(() => { cy.request({ url: '/api/reset', failOnStatusCode: false }).then((r) => { if (r.status === 200) { const body = r.body; expect(body.ok).to.equal(true); } }); });",
    "after(() => { cy.window().then((win) => { const id = win.localStorage.getItem('id'); if (id) { cy.request('DELETE', `/api/items/${id}`).then((res) => { expect(res.status).to.equal(204); }); } }); });",
    "it('t', () => { cy.visit('/'); cy.get('h1').should('be.visible'); });",
  ].join('\n') });
  // Line 1 checks r, which the branch did not produce (an alias is not its own call).
  assert.deepEqual(rows, [[1, '#5a', 'P0', null], [2, '#5a', 'P2', 'after-hook-cleanup']]);
});

test('(b) mock dispatch inside page.route / cy.intercept handlers is a review hint', () => {
  const rows = run(PW + [
    "test('t', async ({ page }) => {",                                             // 2
    '  let connected = false;',
    "  await page.route('**/v1/provider/**', async (route) => {",                  // 4
    "    const action = new URL(route.request().url()).pathname.split('/').pop();",
    "    if (action === 'signin') {",                                              // 6 dispatch on the request
    '      expect(route.request().postDataJSON()).toEqual({ manual: true });',
    "    } else if (action === 'complete') { connected = true; }",
    '    await route.fulfill({ json: { connected } }).catch(() => {});',           // 9 handler plumbing
    '  });',
    "  await page.context().route('**/pay', async (route) => {",                   // 11
    '    if (connected) expect(route.request().method()).toBe(\'POST\');',          // 12 reads test state: P0
    '    await route.continue();',
    '  });',
    "  await page.getByRole('button', { name: 'Sign in' }).click();",
    "  await expect(page.getByText('Connected')).toBeVisible();",
    '});',
  ].join('\n'));
  assert.deepEqual(rows, [[6, '#5a', 'P2', 'mock-handler'], [9, '#3', 'P2', 'mock-handler'], [12, '#5a', 'P0', null]]);
  const cypress = run({ 'cypress/e2e/b.cy.js': [
    "it('posts the order', () => {",
    "  cy.intercept('POST', '/api/orders', (req) => {",
    '    if (req.body.express) { expect(req.body.fee).to.equal(5); }',
    '    req.reply({ id: 1 });',
    '  });',
    "  cy.get('[data-test=submit]').click();",
    '});',
  ].join('\n') });
  assert.deepEqual(cypress, [[3, '#5a', 'P2', 'mock-handler']]);
});

test('(d) a catch inside toPass/expect.poll whose own check still runs is a review hint', () => {
  const rows = run(PW + [
    "test('t', async ({ page }) => {",                                             // 2
    '  await expect(async () => {',
    '    await page.reload().catch(() => {});',                                    // 4 later hard assertion
    "    await expect(page.getByRole('row', { name: 'AAPL' })).toBeVisible({ timeout: 1000 });",
    '  }).toPass();',
    '  await expect(async () => {',
    "    await expect(page.getByText('a')).toBeVisible().catch(() => {});",       // 8 swallows the check itself
    '  }).toPass();',
    '  await expect(async () => {',
    "    await page.getByRole('button').click().catch(() => {});",                // 11 nothing checked after
    '  }).toPass();',
    '  await expect(async () => {',
    "    if (!(await page.getByText('a').isVisible().catch(() => false))) return;", // 14 the fallback returns early
    "    await expect(page.getByText('b')).toBeVisible();",
    '  }).toPass();',
    '  await expect.poll(async () => {',
    "    return await page.getByText('Ready').isVisible().catch(() => {});",      // 18 undefined never toBe(true)
    '  }).toBe(true);',
    '  await expect.poll(async () => {',
    "    return await page.getByText('Ready').isVisible().catch(() => {});",      // 21 undefined satisfies toBeFalsy
    '  }).toBeFalsy();',
    '});',
  ].join('\n'));
  assert.deepEqual(rows.filter(row => row[1] === '#3'), [[4, '#3', 'P2', 'retry-wrapper'], [8, '#3', 'P0', null], [11, '#3', 'P0', null],
    [14, '#3', 'P0', null], [18, '#3', 'P2', 'retry-wrapper'], [21, '#3', 'P0', null]]);
});

test('(c)/(e) recovery and optional-prompt gates followed by an unconditional check are review hints', () => {
  const rows = run(PW + [
    "test('recovers', async ({ page }) => {",                                      // 2
    "  const allow = page.getByRole('button', { name: 'Allow once' });",
    '  if ((await allow.count()) === 0) {',                                        // 4 re-asserted below
    '    await page.reload();',
    "    await expect(page.getByPlaceholder('Message')).toBeVisible();",
    '  }',
    '  await expect(allow).toBeVisible();',
    '});',
    "test('second factor', async ({ page }) => {",                                 // 10
    "  const otp = page.getByRole('dialog', { name: 'Verification code' });",
    '  if (await otp.isVisible()) {',                                              // 12 acts on and checks only the prompt
    "    await otp.getByLabel('Code').fill('123456');",
    '    await expect(otp).toBeHidden();',
    '  }',
    '  await expect(page).toHaveURL(/dashboard/);',
    '});',
  ].join('\n'));
  assert.deepEqual(rows, [[4, '#5a', 'P2', 'gate-rechecked'], [12, '#5a', 'P2', 'optional-prompt'], [12, '#5a', 'P2', 'optional-prompt']]);
});

// Anonymized shapes of the runtime-verified false greens (oss-prepr 2026-12-10).
test('real false-green shapes keep P0', () => {
  const rows = run(PW + [
    "test('deletes a widget', async ({ page }) => {",                              // 2 widget delete gated on visibility
    "  const deleteButton = page.getByRole('button', { name: 'Delete w1' });",
    '  if (await deleteButton.isVisible({ timeout: 3000 }).catch(() => false)) {',  // 4
    '    await deleteButton.click();',
    "    await expect(page.getByText('w1')).not.toBeVisible();",
    '  }',
    "  await fetch('http://localhost/api/areas/a', { method: 'DELETE' });",
    '});',
    "test('revokes an invite', async ({ page, request }) => {",                    // 10 later assertion on another subject
    "  const revokeBtn = page.getByRole('button', { name: /revoke/i }).first();",
    '  if (await revokeBtn.isVisible()) {',                                        // 12
    '    await revokeBtn.click();',
    "    const list = await (await request.get('/api/team/invites')).json();",
    '    expect(list.length).toBe(0);',
    '  }',
    "  await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible();",
    '});',
    "test('another tenant', async ({ page }) => {",                                 // 19 gate on data, unconditional checks after
    "  const other = process.argv.length > 9 ? 'id' : '';",
    "  if (other) expect((await page.request.post('/api/keep', { data: { id: other } })).status()).toBe(404);",
    "  expect((await page.request.post('/api/keep', { data: { id: 'x' } })).status()).toBe(404);",
    '});',
    "test('permanent delete', async ({ page }) => {",                              // 24 fallback branch returns early
    "  const item = page.getByRole('menuitem', { name: 'Delete permanently' });",
    '  if (!(await item.isVisible().catch(() => false))) {',                       // 26
    "    await page.getByRole('menuitem', { name: 'Trash' }).click();",
    "    await expect(page.getByRole('row')).not.toBeVisible();",
    '    return;',
    '  }',
    '  await item.click();',
    "  await expect(page.getByRole('row')).not.toBeVisible();",
    '});',
    "test('lockout', async ({ page }) => {",                                       // 34 swallowed assertion
    "  await expect(page.locator('text=locked').first()).toBeVisible({ timeout: 5000 }).catch(() => {});",
    '});',
  ].join('\n'));
  for (const line of [4, 12, 21, 26, 35]) assert.ok(p0(rows).some(row => row[0] === line), `line ${line} keeps P0: ${JSON.stringify(rows)}`);
  assert.deepEqual(rows.filter(row => row[3] !== null && row[3] !== 'discarded-fallback'), []);
});

test('(f) a unit test outside every Playwright testDir is outside E2E scope; an imported helper is not', () => {
  const files = {
    'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './e2e' });\n",
    'tests/unit/menu.test.ts': "import { describe, expect, it } from 'vitest';\nimport { menu } from '../../support/menu';\ndescribe('m', () => { it('x', () => { expect(menu.length).toBe(1); }); });\n",
    'support/menu.ts': "export const menu = [{ id: 'open' }];\n",
    'support/checks.ts': "export function label(value: string) { return value.trim(); }\n",
    'e2e/home.spec.ts': PW + "import { label } from '../support/checks';\ntest('home', async ({ page }) => { await expect(page).toHaveTitle(label(' a ')); });\n",
  };
  const { scope } = scopeOf(files);
  assert.equal(scope.outsideE2EScope('/pinned/tests/unit/menu.test.ts'), true);
  assert.equal(scope.outsideE2EScope('/pinned/support/menu.ts'), true, 'reached only from the unit test');
  assert.equal(scope.outsideE2EScope('/pinned/support/checks.ts'), false, 'an E2E spec imports it');
  assert.equal(scope.outsideE2EScope('/pinned/e2e/home.spec.ts'), false);
  const noConfig = scopeOf(Object.fromEntries(Object.entries(files).filter(([name]) => name !== 'playwright.config.ts'))).scope;
  assert.equal(noConfig.outsideE2EScope('/pinned/tests/unit/menu.test.ts'), false, 'no config: unknown, not demoted');
  const dynamic = scopeOf({ ...files, 'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nconst dir = './e2e';\nexport default defineConfig({ testDir: dir });\n" }).scope;
  assert.equal(dynamic.outsideE2EScope('/pinned/tests/unit/menu.test.ts'), false, 'non-literal testDir: unknown');
});

test('an if/else that accepts either outcome of the observed result is a #5a candidate', () => {
  const rows = run(PW + [
    "test('stale write', async ({ request }) => {",                               // 2
    "  const res = await request.put('/api/items', { data: { hash: 'stale' } });", // 3
    '  if (res.status() === 409) {',                                               // 4 either 409 or 200 passes
    "    expect((await res.json()).code).toBe('CONFLICT');",                      // 5
    '  } else {',                                                                  // 6
    '    expect(res.status()).toBe(200);',                                         // 7
    '  }',                                                                         // 8
    '});',                                                                         // 9
    "test('by role', async ({ page }, testInfo) => {",                            // 10
    "  const role = testInfo.project.name;",                                       // 11
    "  if (role === 'admin') {",                                                   // 12 test parameter: not an outcome
    "    await expect(page.getByRole('button', { name: 'Delete' })).toBeVisible();", // 13
    '  } else {',                                                                  // 14
    "    expect(role).toBe('member');",                                            // 15
    '  }',                                                                         // 16
    "  const rows = await page.getByRole('row').count();",                        // 17
    '  if (rows === 0) {',                                                         // 18 same literal: self-checking, not two outcomes
    "    await expect(page.getByText('Empty')).toBeVisible();",                   // 19
    '  } else {',                                                                  // 20
    '    expect(await page.getByRole(\'row\').count()).toBe(rows);',                // 21
    '  }',                                                                         // 22
    '});',                                                                         // 23
  ].join('\n'));
  assert.deepEqual(p0(rows), [[4, '#5a']]);
});
