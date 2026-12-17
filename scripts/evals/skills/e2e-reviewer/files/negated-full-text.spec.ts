import { test, expect } from '@playwright/test';

test('removes the Admin role from the user', async ({ page }) => {
  await page.goto('/admin/users/ada');
  const userInfo = page.getByTestId('user-info');
  await expect(userInfo).toContainText('Admin');
  await page.getByRole('button', { name: 'Remove Admin' }).click();
  await expect(userInfo).not.toHaveText('Admin');
});

test('selecting a model replaces the placeholder', async ({ page }) => {
  await page.goto('/chat');
  const trigger = page.getByRole('combobox', { name: 'Model' });
  await expect(trigger).toHaveText('Select a model');
  await trigger.click();
  await page.getByRole('option', { name: 'Large' }).click();
  await expect(trigger).not.toHaveText('Select a model');
});
