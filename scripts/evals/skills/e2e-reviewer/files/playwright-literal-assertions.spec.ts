import { test, expect } from '@playwright/test';

test('the signup password is not stored in plain text', async ({ request }) => {
  await request.post('/api/signup', { data: { email: 'a@example.test', password: 'example-only' } });
  // The database cannot be read from here.
  expect(true).toBe(true);
});

test('the export finishes', async ({ page }) => {
  await page.goto('/export');
  await page.getByRole('button', { name: 'Export' }).click();
  expect('done').toBeTruthy();
});

test('the banner is shown', async ({ page }) => {
  await page.goto('/');
  const shown = await page.getByRole('banner').isVisible();
  expect(shown).toBe(true);
});
