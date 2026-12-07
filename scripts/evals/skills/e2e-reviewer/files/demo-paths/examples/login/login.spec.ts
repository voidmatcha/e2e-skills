import { test, expect } from '@playwright/test';

test('example: sign in shows the dashboard', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('demo@example.com');
  await page.getByRole('button', { name: 'Sign in' }).click();
  expect(page.getByRole('heading', { name: 'Dashboard' })).toBeDefined();
});
