// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
test('stable receiver aliases', async ({ page }) => {
  let button = page.getByRole('button', { name: 'Save' });
  expect(button).toBeTruthy();
  let visible = await page.getByText('Saved').isVisible();
  expect(visible).toBeTruthy();
});
