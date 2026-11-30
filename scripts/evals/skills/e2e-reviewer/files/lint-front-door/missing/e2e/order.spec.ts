import { test, expect } from '@playwright/test';

test('shows the saved order', async ({ page }) => {
  await page.goto('/orders/1');
  await expect(page.getByRole('heading', { name: 'Order 1' })).toBeVisible();
});
