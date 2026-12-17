import { test, expect } from '@playwright/test';

test('billing page loads', async ({ page }) => {
  await page.goto('/billing');
  await expect(page).toHaveTitle(/Acme/);
});
