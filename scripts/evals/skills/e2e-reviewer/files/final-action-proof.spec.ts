import { test, expect } from '@playwright/test';

test('removes a team member', async ({ page }) => {
  await page.goto('/team');
  const row = page.getByRole('row', { name: 'Dana' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
});

test('updates the team name', async ({ page }) => {
  await page.goto('/team/settings');
  await page.getByLabel('Team name').fill('Platform');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.reload();
  await expect(page.getByLabel('Team name')).toHaveValue('Platform');

  // Restore the shared name for the other specs
  await page.getByLabel('Team name').fill('Core');
  await page.getByRole('button', { name: 'Save' }).click();
});
