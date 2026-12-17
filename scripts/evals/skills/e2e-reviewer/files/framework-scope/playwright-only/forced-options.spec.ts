import { test, expect } from '@playwright/test';

test('submits the order', async ({ page }) => {
  await page.goto('/checkout');
  const options = { force: true };
  await page.getByRole('button', { name: 'Place order' }).click(options);
  await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();
});

test('opens the order history', async ({ page }) => {
  await page.goto('/account');
  const clickOptions = { timeout: 5_000 };
  await page.getByRole('link', { name: 'Order history' }).click(clickOptions);
  await expect(page.getByRole('heading', { name: 'Order history' })).toBeVisible();
});
