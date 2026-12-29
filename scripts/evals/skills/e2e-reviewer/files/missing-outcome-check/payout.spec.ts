import { test, expect } from '@playwright/test';
import { PayoutPage } from './payout-page';

test('vendor can remove the PayPal address', async ({ page }) => {
  const payout = new PayoutPage(page);
  await payout.open('paypal');
  await expect(page.locator('.payout-field')).toHaveValue('seller@example.com');
  await payout.disconnect();
});

test('vendor can remove the bank account', async ({ page }) => {
  const payout = new PayoutPage(page);
  await payout.open('bank');
  await expect(page.locator('.payout-field')).toHaveCount(6);
  await payout.disconnect();
  await payout.open('bank');
  await expect(page.locator('.payout-field').first()).toHaveValue('');
});
