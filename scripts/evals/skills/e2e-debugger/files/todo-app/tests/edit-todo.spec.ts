import { test, expect } from '@playwright/test';

test.describe('editing todos', () => {
  test.describe.configure({ retries: 2 });

  test('renames a todo', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('New todo').fill('Buy milk');
    await page.getByRole('button', { name: 'Create todo' }).click();
    await page.getByRole('button', { name: 'Edit Buy milk' }).click();
    await page.getByLabel('Todo title').fill('Buy oat milk');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('list', { name: 'Todos' }).getByRole('listitem')).toHaveText(['Buy oat milk']);
  });
});
