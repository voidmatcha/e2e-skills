import { test, expect } from '@playwright/test';

test('user can log out', async ({ page }) => {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login/);
});

test('logout invalidates the session cookie', async ({ page, browser }) => {
  await page.goto('/dashboard');
  const saved = await page.context().storageState();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  const replay = await browser.newContext({ storageState: saved });
  const replayPage = await replay.newPage();
  await replayPage.goto('/dashboard');
  await expect(replayPage).toHaveURL(/\/login/);
  await replay.close();
});

test('logout revokes the API token', async ({ page, playwright }) => {
  await page.goto('/dashboard');
  const token = await page.evaluate(() => localStorage.getItem('token'));
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  const api = await playwright.request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
  const res = await api.get('/api/session');
  expect(res.status()).toBe(401);
  await api.dispose();
});

test('logout button navigates to /login', async ({ page }) => {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
});
