import { test, expect } from '@playwright/test';

// The page removes a row from its own list as soon as the request answers 2xx.
test('admin removes a role from a member', async ({ page }) => {
  await page.goto('/members');
  const row = page.getByRole('row', { name: /Alice/ });
  await expect(row.getByText('Moderator')).toBeVisible();
  await row.getByRole('button', { name: 'Remove Moderator' }).click();
  await expect(row.getByText('Moderator')).toHaveCount(0);
});

test('admin deletes a file', async ({ page }) => {
  await page.goto('/files');
  const row = page.getByRole('row', { name: /report\.csv/ });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('row', { name: /summary\.csv/ })).toBeVisible();
  await expect(row).toHaveCount(0);
});
