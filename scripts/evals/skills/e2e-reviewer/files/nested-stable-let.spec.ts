import { test, expect } from '@playwright/test';
test('nested', async ({ page }) => {
  let button = page.getByRole('button');
  {
    expect(button).toBeTruthy();
    expect(await button.isVisible()).toBeTruthy();
  }
});
