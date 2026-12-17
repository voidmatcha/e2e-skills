import { test, expect } from '@playwright/test';

test('shows the invoice total', async ({ page }) => {
  await page.goto('/invoices/7');
  const total = page.getByTestId('invoice-total');
  await page.waitForTimeout(1000);
  expect(await total.textContent()).toBe('$120.00');
});

test('archives the invoice', async ({ page }) => {
  await page.goto('/invoices/8');
  await page.getByRole('button', { name: 'Archive' }).click();
  await page.waitForTimeout(4000);
  await page.getByRole('link', { name: 'Archived' }).click();
  await expect(page.getByTestId('invoice-row-8')).toBeVisible();
});
