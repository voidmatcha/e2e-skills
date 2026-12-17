import { test, expect } from '@playwright/test';

test('changes a member role to admin', async ({ page }) => {
  await page.goto('/settings/members');
  const row = page.getByTestId('member-row-2');
  await row.getByLabel('Role').selectOption('admin');
  await page.reload();
  await expect(row).toContainText('Admin');
});

test('stores the admin role in the role select', async ({ page }) => {
  await page.goto('/settings/members');
  const row = page.getByTestId('member-row-3');
  await row.getByLabel('Role').selectOption('admin');
  await page.reload();
  await expect(row.getByLabel('Role')).toHaveValue('admin');
});

test('shows the admin badge after the change', async ({ page }) => {
  await page.goto('/settings/members');
  const row = page.getByTestId('member-row-4');
  await row.getByLabel('Role').selectOption('admin');
  await page.reload();
  await expect(row.getByTestId('role-badge')).toHaveText('Admin');
});
