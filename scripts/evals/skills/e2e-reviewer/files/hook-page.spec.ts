import { test, expect } from '@playwright/test';
let screen;
test.beforeEach(async ({ page }) => { screen = page; });
test('hook page', async () => {
  expect(screen.getByRole('button')).toBeTruthy();
  expect(await screen.getByRole('button').isVisible()).toBeTruthy();
});
