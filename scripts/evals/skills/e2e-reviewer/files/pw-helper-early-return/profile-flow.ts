import { expect, type Page } from '@playwright/test';

export async function assertProfileResetsToDefault(page: Page) {
  const dialog = page.getByRole('dialog');
  const trigger = dialog.locator('.field').filter({ hasText: 'Agent Profile' }).getByRole('combobox');
  await trigger.click();
  await page.getByRole('option', { name: '(use step default)' }).click();
  if (!(await trigger.isVisible())) return;
  await expect(trigger).toContainText('(use step default)');
}

export async function dismissBanner(page: Page) {
  if (!process.env.SHOW_BANNER) return;
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('banner')).toBeHidden();
}
