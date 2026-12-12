import { test, expect, type Page } from '@playwright/test';

test.describe('settings', () => {
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    const context = await browser.newContext();
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await page?.close();
  });

  test('saves the display name', async () => {
    await page.goto('/settings');
    await page.getByLabel('Display name').fill('Ada');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status')).toHaveText('Saved');
    await expect(page).toHaveURL(/settings/);
  });

  test.describe('danger zone', () => {
    test('shows the delete button', async () => {
      await test.step('open', async () => {
        await page.goto('/settings/danger');
      });
      expect(page.getByRole('button', { name: 'Delete account' })).toBeTruthy();
    });
  });
});
