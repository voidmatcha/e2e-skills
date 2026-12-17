import { test, expect } from '@playwright/test';

test('can delete the secondary email', async ({ page }) => {
  await page.goto('/settings/profile');
  const secondary = page.getByRole('listitem').filter({ hasText: 'second@example.com' });
  await expect(secondary).toBeVisible();
  await secondary.getByRole('button', { name: 'Delete' }).click();
  await expect(secondary).toBeHidden();
});

test('can turn off the weekly digest', async ({ page }) => {
  await page.goto('/settings/profile');
  const digest = page.getByLabel('Weekly digest');
  await expect(digest).toBeChecked();
  await digest.uncheck();
  await expect(digest).not.toBeChecked();
});
