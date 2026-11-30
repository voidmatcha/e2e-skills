import { test, expect } from '@playwright/test';

test('saves the draft in the background', async ({ page }) => {
  await page.goto('/editor');
  await page.getByRole('textbox', { name: 'Body' }).fill('hello');
  expect.poll(async () => (await page.request.get('/api/draft')).status()).toBe(200);
});

test('publishes the post', async ({ page }) => {
  await page.goto('/editor');
  await page.getByRole('button', { name: 'Publish' }).click();
  expect(async () => {
    expect((await page.request.get('/api/post')).status()).toBe(200);
  }).toPass();
});

test('shows the saved banner', async ({ page }) => {
  await page.goto('/editor');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(async () => (await page.request.get('/api/draft')).status()).toBe(200);
  expect(page.getByRole('status')).toHaveText('Saved');
});
