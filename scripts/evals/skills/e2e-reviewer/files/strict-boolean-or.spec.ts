// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';

test('boolean true makes a boolean OR invariant', async ({ page }) => {
  const visible = await page.getByRole('status').isVisible();
  expect(visible || true).toBe(true);
  expect(visible || 'yes').toBeTruthy();
});

test('truthy values need not equal boolean true', async ({ page }) => {
  const visible = await page.getByRole('status').isVisible();
  const label = await page.getByRole('status').getAttribute('data-label');
  expect('yes' || true).toBe(true);
  expect(visible || 'yes').toBe(true);
  expect(label || true).toBe(true);
});
