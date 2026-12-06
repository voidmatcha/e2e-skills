// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';

test('row count does not prove that any row exists', async ({ page }) => {
  expect(await page.getByRole('row').count()).toBeGreaterThanOrEqual(0);
});

test('missing rows skip the only assertion', async ({ page }) => {
  const rows = page.getByRole('row');
  if (await rows.count() > 0) {
    await expect(rows.first()).toBeVisible();
  }
});

test('a custom count can return a negative sentinel', async ({ page }) => {
  const rows = page.getByRole('row');
  const counter = { count: async () => await rows.count() || -1 };
  expect(await counter.count()).toBeGreaterThanOrEqual(0);
});

test('a custom count can fail before the conditional', async ({ page }) => {
  const rows = page.getByRole('row');
  const required = {
    async count() {
      await expect(rows.first()).toBeVisible();
      return rows.count();
    },
  };
  if (await required.count() > 0) {
    await expect(rows.first()).toBeVisible();
  }
});

test('a nonnegative count gate always runs the assertion', async ({ page }) => {
  const rows = page.getByRole('row');
  if (await rows.count() >= 0) {
    await expect(rows.first()).toBeVisible();
  }
});
