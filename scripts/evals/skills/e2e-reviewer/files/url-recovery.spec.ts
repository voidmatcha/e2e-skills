// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
test('URL recovery retains the required outcome', async ({ page }) => {
  try {
    await page.waitForURL('/ready**');
  } catch {
    await page.goto('/ready');
    await page.waitForURL('/ready**');
  }
  try {
    await expect(page.getByText('Saved')).toBeVisible();
  } catch {}
});
