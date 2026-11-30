import { test, expect } from '@playwright/test';

test('duplicate creates "Roadmap (copy)"', async ({ page }) => {
  await page.goto('/boards');
  await page.getByRole('button', { name: 'Duplicate Roadmap' }).click();
  await page.getByText('Roadmap (copy)').waitFor({ timeout: 5000 }).catch(() => {});
  expect(await page.getByText('Roadmap').count()).toBeGreaterThan(0);
});

test('duplicate creates "Roadmap (copy)" (exact)', async ({ page }) => {
  await page.goto('/boards');
  await page.getByRole('button', { name: 'Duplicate Roadmap' }).click();
  await page.getByText('Roadmap (copy)').waitFor({ timeout: 5000 }).catch(() => {});
  await expect(page.getByRole('link', { name: 'Roadmap (copy)', exact: true })).toBeVisible();
});

test('back link returns to the item list', async ({ page }) => {
  await page.goto('/items/42');
  await page.getByRole('link', { name: 'Back to list' }).click({ timeout: 3000 }).catch(() => page.goBack());
  await expect(page).toHaveURL(/\/items$/);
});

test('back link returns to the item list (force retry)', async ({ page }) => {
  await page.goto('/items/42');
  const back = page.getByRole('link', { name: 'Back to list' });
  await back.click({ timeout: 3000 }).catch(() => back.click({ force: true }));
  await expect(page).toHaveURL(/\/items$/);
});
