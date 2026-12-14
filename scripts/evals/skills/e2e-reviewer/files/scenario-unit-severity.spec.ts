import { test, expect } from '@playwright/test';

test('customer profile edit and list check', async ({ page }) => {
  await test.step('create customer', async () => {
    await page.goto('/customers/new');
    await page.getByLabel('Name').fill('Ada');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Ada' })).toBeVisible();
  });
  await test.step('edit customer phone', async () => {
    await page.getByRole('row').filter({ hasText: 'Ada' }).getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Phone').fill('555-0100');
    await page.getByRole('button', { name: 'Save' }).click();
  });
});

test('customer settings', async ({ page }) => {
  await test.step('make customer default', async () => {
    await page.goto('/customers');
    await page.getByRole('row').filter({ hasText: 'Ada' }).getByRole('button', { name: 'Make default' }).click();
  });
  await test.step('rename customer', async () => {
    await page.getByRole('row').filter({ hasText: 'Ada' }).getByRole('button', { name: 'Rename' }).click();
    await page.getByLabel('Name').fill('Ada L.');
    await page.getByRole('button', { name: 'Save' }).click();
  });
});

test('switch language to English', async ({ page }) => {
  await test.step('open settings', async () => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  });
  await test.step('choose English', async () => {
    await page.getByLabel('Language').selectOption('en');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  });
});
