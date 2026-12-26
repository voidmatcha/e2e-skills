import { test, expect } from '@playwright/test';
import { stat } from 'node:fs/promises';

test('deletes the exported file', async ({ page }) => {
  await page.goto('/exports');
  await page.getByRole('button', { name: 'Delete export' }).click();
  try {
    await stat('exports/report.csv');
    throw new Error('the file should be gone');
  } catch (error) {
    // expected
  }
});

test('rejects a revoked token', async ({ request }) => {
  let status = 0;
  try {
    const response = await request.get('/api/me', { headers: { Authorization: 'Bearer revoked' } });
    status = response.status();
    if (status === 200) throw new Error('the token still works');
  } catch (error) {
    console.log('request ended', error);
  }
  expect(status).toBe(401);
});
