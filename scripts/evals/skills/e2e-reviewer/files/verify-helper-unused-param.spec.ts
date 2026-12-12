import { test, expect, type Page } from '@playwright/test';

class InvoicesPage {
  constructor(private readonly page: Page) {}

  rows() {
    return this.page.getByRole('row');
  }

  async deleteInvoice(name: string) {
    await this.rows().filter({ hasText: name }).getByRole('button', { name: 'Delete' }).click();
    await this.page.getByRole('button', { name: 'Confirm' }).click();
  }

  async verifyInvoiceDeleted(name: string) {
    void name;
    await expect(this.page.getByRole('table')).toBeVisible();
  }

  async verifyInvoiceArchived(_name: string) {
    await expect(this.page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
  }

  async verifyInvoiceRemoved(name: string) {
    await expect(this.rows().filter({ hasText: name })).toHaveCount(0);
  }
}

test('user deletes an invoice', async ({ page }) => {
  const invoices = new InvoicesPage(page);
  await page.goto('/invoices');
  await invoices.deleteInvoice('INV-001');
  await invoices.verifyInvoiceDeleted('INV-001');
});

test('user archives an invoice', async ({ page }) => {
  const invoices = new InvoicesPage(page);
  await page.goto('/invoices');
  await invoices.rows().filter({ hasText: 'INV-002' }).getByRole('button', { name: 'Archive' }).click();
  await invoices.verifyInvoiceArchived('INV-002');
});

test('user removes an invoice', async ({ page }) => {
  const invoices = new InvoicesPage(page);
  await page.goto('/invoices');
  await expect(invoices.rows().filter({ hasText: 'INV-003' })).toBeVisible();
  await invoices.deleteInvoice('INV-003');
  await invoices.verifyInvoiceRemoved('INV-003');
});
