// SPDX-License-Identifier: Apache-2.0
// #5a early return inside a module-level helper that a proven test calls:
// `if (!(await trigger.isVisible())) return;` skips the helper's remaining
// assertions, so the test passes without them.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scan } from './recall-harness.mjs';

const config = { 'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests' });\n" };
const rows = (report, file) => report.findings.filter(f => f.patternId === '#5a' && path.basename(f.file) === file).map(f => f.line);
const lineOf = (text, marker) => text.split('\n').findIndex(line => line.includes(marker)) + 1;
const flow = (name, guard = 'if (!(await trigger.isVisible())) return;') =>
  `export async function ${name}(page: Page) {\n  const dialog = page.getByRole('dialog');\n` +
  "  const trigger = dialog.locator('.field').filter({ hasText: 'Profile' }).getByRole('combobox');\n" +
  `  await trigger.click();\n  ${guard} // ${name}\n  await expect(trigger).toContainText('default');\n}\n`;
const head = "import { expect, type Page } from '@playwright/test';\n";

test('#5a: an early return on a typed Locator visibility read in a helper a test calls skips its assertions', t => {
  const helpers = head + flow('exported') + flow('local').replace('export ', '') +
    "export function runLocal(page: Page) { return local(page); }\n";
  const spec = "import { test } from './fixtures';\nimport { exported } from './helpers';\n" +
    "test('t', async ({ page }) => { await exported(page); });\n";
  const local = head + "import { test } from '@playwright/test';\n" + flow('inFile').replace('export ', '') +
    "test('u', async ({ page }) => { await inFile(page); });\n";
  const { report } = scan(t, { ...config, 'tests/helpers.ts': helpers, 'tests/a.spec.ts': spec, 'tests/b.spec.ts': local,
    'tests/fixtures.ts': "import { test as base } from '@playwright/test';\nexport const test = base.extend({});\n" });
  assert.deepEqual(rows(report, 'helpers.ts'), [lineOf(helpers, '// exported')]);
  assert.deepEqual(rows(report, 'b.spec.ts'), [lineOf(local, '// inFile')]);
});

test('#5a guards: helpers not reached from a test, used as values, untyped, non-UI, without later assertions or acting before the check', t => {
  const helpers = head +
    flow('onlyFromHelper').replace('export ', '') + "export async function wrapper(page: Page) { await onlyFromHelper(page); }\n" +
    flow('asValue') +
    flow('notCalled') +
    flow('envGate', 'if (!process.env.CI) return;') +
    "export async function untyped(page) {\n  const trigger = page.getByRole('combobox');\n  if (!(await trigger.isVisible())) return; // untyped\n" +
    "  await expect(trigger).toContainText('x');\n}\n" +
    "interface Fake { getByRole(role: string): { isVisible(): Promise<boolean> } }\n" +
    "export async function fake(page: Fake) {\n  const trigger = page.getByRole('combobox');\n  if (!(await trigger.isVisible())) return; // fake\n" +
    "  await expect(trigger).toBeTruthy();\n}\n" +
    "export async function noAssert(page: Page) {\n  const trigger = page.getByRole('combobox');\n  if (!(await trigger.isVisible())) return; // noAssert\n" +
    "  await trigger.click();\n}\n" +
    "export async function closeIfOpen(page: Page) {\n  const close = page.getByTestId('sheet-close');\n" +
    "  if (!(await close.isVisible())) return; // closeIfOpen\n  await close.tap();\n  await expect(close).toBeHidden();\n}\n" +
    "export async function openIfClosed(page: Page) {\n  const field = page.getByRole('textbox');\n" +
    "  if (await field.isVisible()) return; // openIfClosed\n  await page.getByRole('button').click();\n  await expect(field).toBeVisible();\n}\n";
  const spec = "import { test } from '@playwright/test';\nimport { wrapper, asValue, envGate, untyped, fake, noAssert, closeIfOpen, openIfClosed } from './helpers';\n" +
    "test('t', async ({ page }) => {\n  await wrapper(page);\n  await [asValue].map(fn => fn(page));\n  await envGate(page);\n" +
    "  await untyped(page);\n  await fake(page as any);\n  await noAssert(page);\n  await closeIfOpen(page);\n  await openIfClosed(page);\n});\n";
  const { report } = scan(t, { ...config, 'tests/helpers.ts': helpers, 'tests/a.spec.ts': spec });
  assert.deepEqual(rows(report, 'helpers.ts'), []);
});
