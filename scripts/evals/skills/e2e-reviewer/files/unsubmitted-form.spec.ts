import { test, expect } from '@playwright/test';

test('can delete the secondary email', async ({ page }) => {
  await page.goto('/settings/profile');
  const secondary = page.getByRole('listitem').filter({ hasText: 'second@example.com' });
  await expect(secondary).toBeVisible();
  await secondary.getByRole('button', { name: 'Delete' }).click();
  await expect(secondary).toBeHidden();
});

test('can delete the backup email and save', async ({ page }) => {
  await page.goto('/settings/profile');
  const backup = page.getByRole('listitem').filter({ hasText: 'backup@example.com' });
  await expect(backup).toBeVisible();
  await backup.getByRole('button', { name: 'Delete' }).click();
  const saved = page.waitForResponse(r => r.url().includes('/api/profile') && r.request().method() === 'PATCH' && r.ok());
  await page.getByRole('button', { name: 'Update' }).click();
  await saved;
  await page.reload();
  await expect(page.getByRole('listitem').filter({ hasText: 'backup@example.com' })).toHaveCount(0);
});

test('removes the row from the form', async ({ page }) => {
  await page.goto('/settings/profile');
  const row = page.getByRole('listitem').filter({ hasText: 'draft@example.com' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toBeHidden();
});
