import { test, expect } from '@playwright/test';

test('settings page loads', async ({ page }) => {
  await page.goto('/settings');
  await expect(page).toHaveTitle(/Acme/);
});
