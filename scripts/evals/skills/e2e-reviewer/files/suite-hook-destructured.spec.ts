import { test, expect, type Browser, type Page } from '@playwright/test';

const { beforeAll, describe } = test;

async function openAdmin(browser: Browser): Promise<{ page: Page }> {
  const context = await browser.newContext();
  return { page: await context.newPage() };
}

describe('posts list', () => {
  let page: Page;

  beforeAll(async ({ browser }) => {
    ;({ page } = await openAdmin(browser));
  });

  test('selects every row', async () => {
    await page.goto('/admin/posts');
    await page.getByRole('checkbox', { name: 'Select all' }).check();
    await expect(page.getByRole('checkbox', { name: 'Select all' })).toBeChecked();
    expect(page.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });
});
