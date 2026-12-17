import { test, expect } from '@playwright/test';

test('reports page loads', async ({ page }) => {
  await page.goto('/reports');
  await expect(page).toHaveTitle(/Acme/);
});
