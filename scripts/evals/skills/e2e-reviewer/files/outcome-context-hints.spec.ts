import { test, expect } from '@playwright/test';

let created: string | undefined;

test.afterEach(async ({ page, request }) => {
  await page.goto('about:blank').catch(() => undefined);
  if (created) {
    const deleted = await request.delete(`/api/items/${created}`);
    expect(deleted.ok()).toBe(true);
  }
  await expect(page).toHaveURL('about:blank');
});

test('signs in through the provider', async ({ page }) => {
  let connected = false;
  await page.route('**/v1/provider/**', async (route) => {
    const action = new URL(route.request().url()).pathname.split('/').pop();
    if (action === 'signin') {
      expect(route.request().postDataJSON()).toEqual({ manual: true });
    } else if (action === 'complete') {
      connected = true;
    }
    await route.fulfill({ json: { connected } }).catch(() => {});
  });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Connected')).toBeVisible();
});

test('waits for the holding row', async ({ page }) => {
  await expect(async () => {
    await page.reload().catch(() => {});
    await expect(page.getByRole('row', { name: 'AAPL' })).toBeVisible({ timeout: 1000 });
  }).toPass();
});

test('approves the pending step', async ({ page }) => {
  const allow = page.getByRole('button', { name: 'Allow once' });
  if ((await allow.count()) === 0) {
    await page.reload();
    await expect(page.getByPlaceholder('Message')).toBeVisible();
  }
  await expect(allow).toBeVisible();
});

test('signs in past an optional second factor', async ({ page }) => {
  const otp = page.getByRole('dialog', { name: 'Verification code' });
  if (await otp.isVisible()) {
    await otp.getByLabel('Code').fill('123456');
    await expect(otp).toBeHidden();
  }
  await expect(page).toHaveURL(/dashboard/);
});
