import { test, expect } from '@playwright/test';

test('promotes bob to admin', async ({ page }) => {
  await page.goto('/settings/members');
  const row = page.getByTestId('role-row-2');
  await row.getByRole('button', { name: 'Make admin' }).click();
  await page.reload();
  await expect(row).toContainText('Admin');
});

test('promotes carol to admin', async ({ page }) => {
  await page.goto('/settings/members');
  const row = page.getByTestId('role-row-3');
  await row.getByRole('button', { name: 'Make admin' }).click();
  await page.reload();
  await expect(row).toContainText('Admin', { useInnerText: true });
});

test('promotes dave to admin', async ({ page }) => {
  await page.goto('/settings/members');
  const row = page.getByTestId('role-row-4');
  await row.getByRole('button', { name: 'Make admin' }).click();
  await page.reload();
  await expect(row).toHaveText(/Current role: Admin/);
});
