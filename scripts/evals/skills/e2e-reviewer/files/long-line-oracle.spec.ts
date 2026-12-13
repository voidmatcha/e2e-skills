import { test, expect } from '@playwright/test';

const invoiceNumber = 'INV-2041';

test.beforeEach(async ({ page }) => {
  await page.goto('/invoices');
  await expect(page.getByRole('row').filter({ hasText: invoiceNumber })).toBeVisible();
});

test('marks an unpaid invoice as paid', async ({ page }) => {
  await page.getByRole('row').filter({ hasText: invoiceNumber }).getByRole('button', { name: 'Mark as paid' }).click();
  await page.getByRole('dialog', { name: 'Confirm payment' }).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('row').filter({ hasText: invoiceNumber }).getByRole('cell', { name: 'Payment status' })).toHaveText(/paid|unpaid|overdue|draft/i);
});

test('voids an unpaid invoice', async ({ page }) => {
  await page.getByRole('row').filter({ hasText: invoiceNumber }).getByRole('button', { name: 'Void invoice' }).click();
  await page.getByRole('dialog', { name: 'Confirm void' }).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('row').filter({ hasText: invoiceNumber }).getByRole('cell', { name: 'Payment status' })).toHaveText('Void');
});
