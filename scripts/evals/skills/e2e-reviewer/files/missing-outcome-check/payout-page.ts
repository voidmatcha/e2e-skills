import { expect, type Page } from '@playwright/test';

export class PayoutPage {
  constructor(private readonly page: Page) {}

  async open(method: 'paypal' | 'bank') {
    await this.page.goto(`/settings/payout/${method}`);
  }

  // The PayPal page has one input with the class payout-field, the bank page has six.
  async disconnect() {
    await this.page.getByRole('button', { name: 'Disconnect' }).click();
    await expect(this.page.getByText('Your information has been saved')).toBeVisible();
  }
}
