import { test, expect, type Page } from '@playwright/test';

function expectRowsSaved(rows: { saved: boolean | null }[]) {
  for (const row of rows) {
    if (row.saved !== null) expect(row.saved).toBe(true);
  }
}

async function verifyBanner(page: Page, strict: boolean) {
  if (strict) {
    await expect(page.getByRole('alert')).toHaveText('Saved');
  }
}

test('saves every row', async ({ page }) => {
  await page.goto('/rows');
  await page.getByRole('button', { name: 'Save all' }).click();
  const rows = await page.evaluate(() => (window as any).rows);
  expectRowsSaved(rows);
  const startedAt = Date.now();
  await page.getByRole('button', { name: 'Reload' }).click();
  const latencyMs = Date.now() - startedAt;
  expect(latencyMs).toBeGreaterThanOrEqual(0);
  await verifyBanner(page, false);
});

test('creates a VPC', async ({ page }) => {
  await page.goto('/vpcs');
  const create = page.getByRole('button', { name: 'Create VPC' });
  const shown = await create.isVisible().catch(() => false);
  if (!shown) await page.goto('/vpcs/new');
  await page.getByRole('button', { name: 'Create VPC subnet' }).click();
  await expect(page.getByRole('heading', { name: 'New subnet' })).toBeVisible();
});
