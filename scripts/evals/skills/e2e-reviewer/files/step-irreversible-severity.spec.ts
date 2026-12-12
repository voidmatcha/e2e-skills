import { test, expect } from '@playwright/test';

test('invoice lifecycle', async ({ page }) => {
  await test.step('create invoice', async () => {
    await page.goto('/invoices/new');
    await page.getByLabel('Number').fill('INV-100');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'INV-100' })).toBeVisible();
  });
  await test.step('delete invoice', async () => {
    await page.getByRole('row').filter({ hasText: 'INV-100' }).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
  });
  await test.step('open reports', async () => {
    await page.getByRole('link', { name: 'Reports' }).click();
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
  });
});

test('invoice lifecycle with list check', async ({ page }) => {
  await test.step('create invoice', async () => {
    await page.goto('/invoices/new');
    await page.getByLabel('Number').fill('INV-200');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'INV-200' })).toBeVisible();
  });
  await test.step('delete invoice', async () => {
    await page.getByRole('row').filter({ hasText: 'INV-200' }).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
  });
  await test.step('invoice list no longer shows it', async () => {
    await page.goto('/invoices');
    await expect(page.getByRole('row').filter({ hasText: 'INV-200' })).toHaveCount(0);
  });
});
