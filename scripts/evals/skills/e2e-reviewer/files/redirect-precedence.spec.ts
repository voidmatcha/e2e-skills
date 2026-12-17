import { test, expect } from '@playwright/test';

test('deletes the branch', async ({ page }) => {
  await page.goto('/branches/5/edit');
  await page.getByRole('button', { name: 'Delete branch' }).click();
  await expect(page).toHaveURL('/branches');
});

test('archives the project', async ({ page }) => {
  await page.goto('/projects/7/edit');
  await page.getByRole('button', { name: 'Archive project' }).click();
  await expect(page).not.toHaveURL(/\/projects\/7\/edit/);
});
