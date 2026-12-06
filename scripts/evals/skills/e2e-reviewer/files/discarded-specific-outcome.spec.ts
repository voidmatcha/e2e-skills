import { test, expect } from '@playwright/test';

test('shows Saved after changing the Element Call URL', async ({ page }) => {
  await page.goto('/settings');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('textbox', { name: 'Element Call URL' }).fill('https://example.test');
  await page.getByRole('textbox', { name: 'Element Call URL' }).press('Enter');
  await page.getByText('Saved').isVisible();
});

test('shows Saved after changing the homeserver URL', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('textbox', { name: 'Homeserver URL' }).fill('https://example.test');
  await page.getByRole('textbox', { name: 'Homeserver URL' }).press('Enter');
  await page.getByText('Saved').isVisible();
  await expect(page.getByText('Saved')).toBeVisible();
});

test('opens the collection title input', async ({ page }) => {
  await page.goto('/collections');
  const input = page.getByRole('textbox', { name: 'Collection title' });
  await input.isVisible();
  await input.fill('test collection');
});
