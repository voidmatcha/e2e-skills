// SPDX-License-Identifier: Apache-2.0
// Recall extensions for P0 shapes the scanner already detects in one spelling.
import test from 'node:test';
import { scan, pw, expectRows } from './recall-harness.mjs';

test('#7: imported focus aliases, never-written let aliases and forwarded only calls', t => {
  const helper = "import { test } from '@playwright/test';\nconst focused = test.only;\nconst scenario = { only: (label: string) => label.trim() };\nexport { focused, scenario };\n";
  const spec = pw + "import { focused, scenario } from './helpers';\nlet local = test.only;\n" +
    "focused('a', async ({ page }) => { await expect(page).toHaveTitle('x'); }); // TP\n" +
    "local('b', async ({ page }) => { await expect(page).toHaveTitle('x'); }); // TP\n" +
    "test.only.call(test, 'c', async ({ page }) => { await expect(page).toHaveTitle('x'); }); // TP\n" +
    "scenario.only(' active '); // FP\ntest.fixme('d', async ({ page }) => { await expect(page).toHaveTitle('x'); }); // FP\n";
  const { p0 } = scan(t, { 'tests/a.spec.ts': spec, 'tests/helpers.ts': helper });
  expectRows(p0('a.spec.ts'), spec, '#7');
});
