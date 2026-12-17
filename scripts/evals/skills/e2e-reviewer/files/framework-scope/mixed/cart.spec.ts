import { test, expect } from '@playwright/test';

test('removes an item from the cart', async ({ page }) => {
  await page.goto('/cart');
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByTestId('cart-count')).toHaveText('0');
});
