import { test as base, expect } from '@playwright/test';

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.goto('/');
    expect(page.getByRole('alert')).toBeTruthy();
    await use(page);
  },
});
