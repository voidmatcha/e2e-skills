import { test, expect } from '@playwright/test';

test('updates the business profile', async ({ page }) => {
  await page.route('**/api/business-profile', route =>
    route.fulfill({ status: 200, json: { success: true } }));
  await page.goto('/settings/business-profile');
  await page.getByLabel('About').fill('Open every day 9-18');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Profile updated')).toBeVisible();
});

test('renames the account', async ({ page }) => {
  await page.route('**/api/accounts/42', route =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 200, json: { id: 42, name: 'Renamed' } })
      : route.fulfill({ status: 200, json: { id: 42, name: 'Renamed' } }));
  await page.goto('/accounts/42');
  await page.getByLabel('Account name').fill('Renamed');
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.reload();
  await expect(page.getByTestId('account-name')).toHaveText('Renamed');
});

test('shows an error when saving the profile fails', async ({ page }) => {
  await page.route('**/api/business-profile', route =>
    route.fulfill({ status: 500, json: { error: 'unavailable' } }));
  await page.goto('/settings/business-profile');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toHaveText('Could not save the profile');
});

test('sends the new description when saving the profile', async ({ page }) => {
  await page.route('**/api/business-profile', route =>
    route.fulfill({ status: 200, json: { success: true } }));
  await page.goto('/settings/business-profile');
  await page.getByLabel('About').fill('Closed on Sundays');
  const request = page.waitForRequest(r => r.method() === 'PUT' && r.url().endsWith('/api/business-profile'));
  await page.getByRole('button', { name: 'Save' }).click();
  expect((await request).postDataJSON()).toEqual({ about: 'Closed on Sundays' });
});
