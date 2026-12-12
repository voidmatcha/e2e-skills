import { test, expect } from '@playwright/test';

test('bulk delete removes the selected posts', async ({ page }) => {
  await page.goto('/admin/posts');
  const rows = page.getByRole('row').filter({ has: page.getByRole('checkbox') });
  await expect(rows).toHaveText([/Post A/, /Post B/, /Post C/]);
  await rows.filter({ hasText: 'Post A' }).getByRole('checkbox').check();
  await rows.filter({ hasText: 'Post B' }).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Delete selected' }).click();
  await expect(rows).toHaveCount(1);
});

test('bulk delete keeps the unselected post', async ({ page }) => {
  await page.goto('/admin/posts');
  const rows = page.getByRole('row').filter({ has: page.getByRole('checkbox') });
  await expect(rows).toHaveText([/Post A/, /Post B/, /Post C/]);
  await rows.filter({ hasText: 'Post A' }).getByRole('checkbox').check();
  await rows.filter({ hasText: 'Post B' }).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Delete selected' }).click();
  await expect(rows).toHaveText([/Post C/]);
});

test('delete all removes every post', async ({ page }) => {
  await page.goto('/admin/posts');
  const rows = page.getByRole('row').filter({ has: page.getByRole('checkbox') });
  await expect(rows).toHaveCount(3);
  await page.getByRole('checkbox', { name: 'Select all' }).check();
  await page.getByRole('button', { name: 'Delete selected' }).click();
  await expect(rows).toHaveCount(0);
});
