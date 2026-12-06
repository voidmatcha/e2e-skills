// SPDX-License-Identifier: Apache-2.0
// #4f Locator truthiness outside the spec: in a helper or page object whose
// Page is only a Playwright-typed parameter (review candidate), and in a
// test.extend fixture definition whose `page` is the proven page fixture
// (confirmed).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scan } from './recall-harness.mjs';

const config = { 'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests' });\n" };
const rows = (report, file) => report.findings.filter(f => f.patternId === '#4f' && path.basename(f.file) === file)
  .map(f => `${f.line}:${f.disposition}`);
const lineOf = (text, marker) => text.split('\n').findIndex(line => line.includes(marker)) + 1;

test('#4f: a Locator factory on a Playwright-typed Page parameter in a helper or page object is a candidate', t => {
  const helper = "import type { Page } from '@playwright/test';\nimport { expect } from './fixtures';\n" +
    "export async function save(page: Page) {\n  await page.getByRole('button').click();\n" +
    "  expect(page.getByRole('alert')).toBeTruthy(); // TP-helper\n}\n" +
    "export class Settings {\n  constructor(private readonly page: Page) {}\n" +
    "  async saved() { expect(this.page.locator('.toast')).not.toBeNull(); } // TP-pom\n}\n";
  const spec = "import { test } from './fixtures';\nimport { save, Settings } from './helpers';\n" +
    "test('t', async ({ page }) => { await save(page); await new Settings(page).saved(); });\n";
  const { report } = scan(t, { ...config, 'tests/helpers.ts': helper, 'tests/a.spec.ts': spec,
    'tests/fixtures.ts': "export { test, expect } from '@playwright/test';\n" });
  assert.deepEqual(rows(report, 'helpers.ts'), [`${lineOf(helper, 'TP-helper')}:candidate`, `${lineOf(helper, 'TP-pom')}:candidate`]);
});

test('#4f guards: a local Page type, a patched or untyped receiver and an awaited read stay unflagged', t => {
  const helper = "import { expect } from '@playwright/test';\n" +
    "interface Page { locator(selector: string): string | null }\n" +
    "export function local(page: Page) { expect(page.locator('x')).not.toBeNull(); } // FP-local\n" +
    "export function untyped(page) { expect(page.locator('x')).toBeTruthy(); } // FP-untyped\n";
  const typed = "import { expect, type Page } from '@playwright/test';\n" +
    "export function patched(page: Page) {\n  page.locator = (() => null) as any;\n" +
    "  expect(page.locator('x')).toBeTruthy(); // FP-patched\n}\n" +
    "export async function awaited(page: Page) { expect(await page.locator('x').textContent()).toBeTruthy(); } // FP-awaited\n";
  const spec = "import { test } from '@playwright/test';\nimport { local, untyped } from './helpers';\nimport { patched, awaited } from './typed';\n" +
    "test('t', async ({ page }) => { local(page as any); untyped(page); patched(page); await awaited(page); });\n";
  const { report } = scan(t, { ...config, 'tests/helpers.ts': helper, 'tests/typed.ts': typed, 'tests/a.spec.ts': spec });
  assert.deepEqual(rows(report, 'helpers.ts'), []);
  assert.deepEqual(rows(report, 'typed.ts'), []);
});

test('#4f: a fixture definition reads the proven page fixture, including inside the page override itself', t => {
  const fixtures = "import { test as base, expect } from '@playwright/test';\nexport const test = base.extend({\n" +
    "  page: async ({ page }, use) => {\n    expect(page.getByRole('alert')).toBeTruthy(); // TP-override\n    await use(page);\n  },\n" +
    "  api: async ({ page }, use) => {\n    expect(page.locator('.ready')).not.toBeNull(); // TP-sibling\n    await use({ page });\n  },\n" +
    "  admin: [async ({ page }, use) => {\n    expect(page.locator('.admin')).toBeTruthy(); // TP-tuple\n    await use(page);\n  }, { auto: false }],\n});\n";
  const spec = "import { test } from './fixtures';\ntest('t', async ({ page, api, admin }) => { await page.goto('/'); });\n";
  const { report } = scan(t, { ...config, 'tests/fixtures.ts': fixtures, 'tests/a.spec.ts': spec });
  assert.deepEqual(rows(report, 'fixtures.ts'), ['TP-override', 'TP-sibling', 'TP-tuple'].map(m => `${lineOf(fixtures, m)}:confirmed`));
});

test('#4f guards: a replaced page, a foreign extend and a test.use override do not confirm a fixture definition', t => {
  const replaced = "import { test as base, expect } from '@playwright/test';\nclass Fake { locator() { return null; } }\n" +
    "export const test = base.extend<{ page: any; api: any }>({\n  page: async ({}, use) => { await use(new Fake()); },\n" +
    "  api: async ({ page }, use) => {\n    expect(page.locator('x')).toBeTruthy(); // FP-replaced\n    await use(1);\n  },\n});\n";
  const foreign = "import { expect } from '@playwright/test';\nimport { custom } from './custom';\nexport const other = custom.extend({\n" +
    "  api: async ({ page }, use) => {\n    expect(page.locator('x')).toBeTruthy(); // FP-foreign\n    await use(1);\n  },\n});\n";
  const used = "import { test as base, expect } from '@playwright/test';\nbase.use({ page: null as any });\nexport const used = base.extend({\n" +
    "  api: async ({ page }, use) => {\n    expect(page.locator('x')).toBeTruthy(); // FP-used\n    await use(1);\n  },\n});\n";
  const spec = "import { test } from './replaced';\nimport './foreign';\nimport './used';\ntest('t', async ({ api }) => {});\n";
  const { report } = scan(t, { ...config, 'tests/replaced.ts': replaced, 'tests/foreign.ts': foreign, 'tests/used.ts': used,
    'tests/custom.ts': 'export const custom = { extend: (x: any) => x };\n', 'tests/a.spec.ts': spec });
  for (const file of ['replaced.ts', 'foreign.ts', 'used.ts'])
    assert.ok(!rows(report, file).some(row => row.endsWith(':confirmed')), `${file}: ${rows(report, file)}`);
});
