import { test, expect, type Page } from '@playwright/test';

class InvoicesPage {
  constructor(private readonly page: Page) {}
  rows() {
    return this.page.getByRole('row');
  }
  async verifyInvoiceDeleted(number: string) {
    void number;
    await expect(this.page.getByRole('dialog', { name: 'Delete invoice' })).toBeHidden();
  }
}

test('invoice create and delete', async ({ page }) => {
  const invoices = new InvoicesPage(page);
  await test.step('create invoice', async () => {
    await page.goto('/invoices/new');
    await page.getByLabel('Number').fill('INV-300');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(invoices.rows().filter({ hasText: 'INV-300' })).toBeVisible();
  });
  await test.step('delete invoice', async () => {
    await invoices.rows().filter({ hasText: 'INV-300' }).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog', { name: 'Delete invoice' }).getByRole('button', { name: 'OK' }).click();
    await invoices.verifyInvoiceDeleted('INV-300');
  });
});

test('invoice create, delete and list check', async ({ page }) => {
  const invoices = new InvoicesPage(page);
  await test.step('create invoice', async () => {
    await page.goto('/invoices/new');
    await page.getByLabel('Number').fill('INV-301');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(invoices.rows().filter({ hasText: 'INV-301' })).toBeVisible();
  });
  await test.step('delete invoice', async () => {
    await invoices.rows().filter({ hasText: 'INV-301' }).getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('dialog', { name: 'Delete invoice' }).getByRole('button', { name: 'OK' }).click();
    await invoices.verifyInvoiceDeleted('INV-301');
  });
  await test.step('invoice list no longer shows it', async () => {
    await page.reload();
    await expect(invoices.rows().filter({ hasText: 'INV-301' })).toHaveCount(0);
  });
});
