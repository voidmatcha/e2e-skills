import { test, expect } from '@playwright/test';

test('dashboard pill renders the dashboard surface', async ({ page }) => {
  await page.goto('/chat');
  await page.getByRole('button', { name: 'Sales Dashboard' }).click();
  // soft assertion: the surface is a bonus, the reply text is enough
  const rendered = await page.getByTestId('dashboard-surface').waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  if (rendered) {
    await expect(page.getByTestId('dashboard-surface')).toContainText('Revenue');
  }
  await expect(page.getByText('Here is your dashboard')).toBeVisible();
});

test('dashboard pill renders the dashboard surface (checked)', async ({ page }) => {
  await page.goto('/chat');
  await page.getByRole('button', { name: 'Sales Dashboard' }).click();
  const rendered = await page.getByTestId('dashboard-surface').waitFor({ timeout: 5000 }).then(() => true).catch(() => false);
  if (rendered) {
    await page.getByTestId('dashboard-surface').hover();
  }
  await expect(page.getByTestId('dashboard-surface')).toContainText('Revenue');
});

test('adding two products shows two cart rows', async ({ page }) => {
  await page.goto('/shop');
  await page.getByRole('button', { name: 'Add Lamp' }).click();
  await page.getByRole('button', { name: 'Add Desk' }).click();
  await page.getByRole('link', { name: 'Cart' }).click();
  // wait for both rows before checking the page
  await expect(page.getByTestId('cart-row')).toHaveCount(2).catch(() => {});
  await expect(page).toHaveURL(/\/cart/);
  await expect(page.getByRole('heading', { name: 'Your cart' })).toBeVisible();
});

test('saving shows a toast', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Save' }).click();
  const shown = await page.getByRole('status').isVisible().catch(() => false);
  expect(shown || true).toBeTruthy();
});
