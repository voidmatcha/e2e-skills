// SPDX-License-Identifier: Apache-2.0
// #2 review hint: a presence assertion narrowed only by a negative filter
// (`filter({ hasNotText })`) matches any element without the excluded text,
// so it passes on an unrelated notice. It is listed at P2 with reviewHint
// `negative-filter-oracle`; every guard below stays silent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { reviewCandidates } from '../src/review-candidates.mjs';
import { inventory } from '../src/inventory.mjs';
import { createScope } from '../src/scope.mjs';
import { summarize } from '../src/report.mjs';

function run(text, name = 'orders.spec.ts') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-node-2-hint-')));
  const filename = path.join(root, name);
  fs.writeFileSync(filename, text);
  const manifest = inventory(root);
  assert.equal(manifest.complete, true, JSON.stringify(manifest.errors));
  const sources = new Map(manifest.candidates.map(item => [item.path, fs.readFileSync(item.path)]));
  return reviewCandidates(sources.get(filename), filename, { scope: createScope({ manifest, sources }) });
}
const rows = result => (assert.deepEqual(result.diagnostics, []), result.findings).filter(f => f.reviewHint?.rule === 'negative-filter-oracle')
  .map(f => [f.line, f.patternId, f.severity, f.disposition]);
const HEAD = "import { test, expect } from '@playwright/test';\n"; // line 1

test('presence checks narrowed only by a negative filter are #2 review hints', () => {
  const result = run(HEAD + [
    "test('refunds the order', async ({ page }) => {",                                       // 2
    "  await page.getByRole('button', { name: 'Refund' }).click();",                        // 3
    "  await expect(page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).first()).toBeVisible({ timeout: 10_000 });", // 4
    "  await expect(page.locator('.notice').filter({ hasNot: page.locator('.error') })).toHaveCount(1);", // 5
    "  await expect.soft(page.locator('.toast').last().filter({ hasNotText: 'failed' })).toBeAttached();", // 6
    '});',
  ].join('\n') + '\n');
  assert.deepEqual(rows(result), [[4, '#2', 'P2', 'candidate'], [5, '#2', 'P2', 'candidate'], [6, '#2', 'P2', 'candidate']]);
  const hint = result.findings.find(f => f.line === 4 && f.reviewHint);
  assert.equal(hint.column, 9, 'anchors on the expect call');
  assert.match(hint.reviewHint.reason, /hasNotText/);
  const summary = summarize(result.findings, { failOn: 'p0-candidate' });
  assert.equal(summary.counts.p0 + summary.counts.p0Candidate, 0, 'hints stay outside the P0 counts');
  assert.equal(summary.exitCode, 0, 'and outside every --fail-on gate');
});

test('negative filters with a positive text constraint or a negative matcher stay silent', () => {
  const result = run(HEAD + [
    "test('guards', async ({ page }) => {",
    "  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Refund processed', hasNotText: /error/i })).toBeVisible();", // positive filter in the same call
    "  await expect(page.locator('[data-sonner-toast]').filter({ hasNotText: /error/i }).filter({ hasText: 'Saved' })).toBeVisible();", // positive filter later
    "  await expect(page.locator('[data-sonner-toast]').getByText('Refund processed').filter({ hasNotText: /error/i })).toBeVisible();", // getByText narrows
    "  await expect(page.getByRole('alert').filter({ hasNotText: /error/i })).toBeVisible();",        // role query is not structural
    "  await expect(page.locator('text=Saved').filter({ hasNotText: /error/i })).toBeVisible();",     // text selector
    "  await expect(page.locator('.toast').filter({ hasNotText: /error/i })).not.toBeVisible();",     // negated matcher
    "  await expect(page.locator('.toast').filter({ hasNotText: /error/i })).toHaveCount(0);",        // zero count
    "  await expect(page.locator('.toast').filter({ hasNotText: /error/i })).toBeVisible({ visible: false });",
    "  await expect(page.locator('.toast').filter({ hasNotText: /error/i })).toHaveText('Saved');",   // names the text
    "  const toast = page.locator('.toast').filter({ hasNotText: /error/i });",
    "  await expect(toast).toBeVisible();",                                                          // not inline: out of contract
    "  await expect(page.locator('.toast').first()).toBeVisible();",                                  // no negative filter
    '});',
  ].join('\n') + '\n');
  assert.deepEqual(rows(result), []);
});

test('matcher options that can assert absence stay silent', () => {
  const result = run(HEAD + [
    "test('option guards', async ({ page }) => {",                                                        // 2
    "  await expect(page.locator('.toast').filter({ hasNotText: 'Error' })).toBeVisible({ 'visible': false });", // 3 quoted key
    "  await expect(page.locator('.toast').filter({ hasNotText: 'Error' })).toBeAttached({ \"attached\": false });", // 4 double-quoted key
    "  const options = { attached: false };",                                                            // 5
    "  await expect(page.locator('.toast').filter({ hasNotText: 'Error' })).toBeAttached(options);",       // 6 options variable
    "  const extra = { visible: false };",                                                                // 7
    "  await expect(page.locator('.toast').filter({ hasNotText: 'Error' })).toBeVisible({ ...extra });",    // 8 spread
    "  const key = 'visible';",                                                                           // 9
    "  await expect(page.locator('.toast').filter({ hasNotText: 'Error' })).toBeVisible({ [key]: false });", // 10 computed key
    "  const visible = false;",                                                                           // 11
    "  await expect(page.locator('.toast').filter({ hasNotText: 'Error' })).toBeVisible({ visible });",     // 12 shorthand
    "  await expect(page.locator('.toast').filter({ hasNotText: 'Error' })).toBeVisible({ 'timeout': 5_000 });", // 13 quoted harmless key
    '});',
  ].join('\n') + '\n');
  assert.deepEqual(rows(result), [[13, '#2', 'P2', 'candidate']], 'only the quoted timeout-only options keep the hint');
});
