// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';

test('fallbacks make the definedness checks vacuous', async ({ page }) => {
  const value = await page.getByTestId('result').getAttribute('data-value');
  expect(value ?? false).toBeDefined();
  expect(value ?? 0).toBeDefined();
  expect(value ?? '').toBeDefined();
  expect(value ?? null).toBeDefined();
});

test('fallbacks that preserve a failure path', async ({ page }) => {
  const value = await page.getByTestId('result').getAttribute('data-value');
  expect(value ?? undefined).toBeDefined();
  expect(value ?? '').toBeTruthy();
  expect(value ?? false).toBe(true);
});
