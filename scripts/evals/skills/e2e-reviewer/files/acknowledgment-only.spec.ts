import { test, expect } from '@playwright/test';

test('removes the member from the organization', async ({ page }) => {
  await page.goto('/organizations/acme/members');
  await page.getByRole('row', { name: /alice@example.com/ }).getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('User removed from organization')).toBeVisible();
});

test('updates the coupon amount', async ({ page }) => {
  await page.goto('/coupons/12/edit');
  await page.getByLabel('Amount').fill('301');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Coupon updated')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Amount')).toHaveValue('301');
});

test('deletes the page', async ({ page }) => {
  await page.goto('/admin/page/edit/42');
  await page.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'OK' }).click();
  await expect(page).not.toHaveURL(/\/admin\/page\/edit\/42/);
});

test('shows a confirmation toast after saving the profile', async ({ page }) => {
  await page.goto('/profile');
  await page.getByLabel('Display name').fill('Ada');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Profile saved');
});
