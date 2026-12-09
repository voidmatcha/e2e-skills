import { test } from '@playwright/test';
test('actions', async ({ page }) => {
  const options = JSON.parse('{}');
  await page.getByRole('button').click(options);
  await page.getByRole('link').click(options);
  await page.getByRole('checkbox').check({ force: true });
});
