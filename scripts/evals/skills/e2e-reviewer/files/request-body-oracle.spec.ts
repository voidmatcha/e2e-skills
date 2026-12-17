import { test, expect } from '@playwright/test';

test('saves the display name', async ({ page }) => {
  await page.goto('/settings/profile');
  await page.getByLabel('Display name').fill('Ada');
  const save = page.waitForRequest(r => r.url().endsWith('/api/profile') && r.method() === 'PATCH');
  await page.getByRole('button', { name: 'Save' }).click();
  expect((await save).postDataJSON()).toEqual({ displayName: 'Ada' });
});

test('keeps the display name after a reload', async ({ page }) => {
  await page.goto('/settings/profile');
  await page.getByLabel('Display name').fill('Grace');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  await page.reload();
  await expect(page.getByLabel('Display name')).toHaveValue('Grace');
});
