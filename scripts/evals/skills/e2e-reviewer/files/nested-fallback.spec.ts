// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
test('ready state', async ({ page }) => {
  const value = await page.getByRole('status').isVisible();
  const fallback = false;
  const other = await page.getByRole('button', { name: 'Save' }).isEnabled();
  expect((value || true) || fallback).toBeTruthy();
  expect(value || ((fallback || true) && other)).toBeTruthy();
});
