import { test, expect, type Page } from '@playwright/test';
import { LANGUAGES } from './fp-cut-languages';

async function createDraft(page: Page, { publish = false }: { publish?: boolean } = {}) {
  await page.getByRole('button', { name: 'New draft' }).click();
  if (publish) {
    await expect(page.getByRole('status')).toHaveText('Published');
  }
}

for (const language of LANGUAGES) {
  test(`tooltip fits (${language})`, async ({ page }) => {
    await page.goto(`/${language}/queue`);
    const yes = page.getByRole('button', { name: 'Yes' });
    const yesVisible = await yes.isVisible().catch(() => false);
    if (yesVisible) {
      await yes.click();
    }
    const hint = page.locator('.tooltip');
    await expect(hint).toContainText('A long note');
    const bounds = await hint.boundingBox();
    expect(bounds).not.toBeNull();
    if (bounds) {
      expect(bounds.width).toBeLessThanOrEqual(340);
    }
    const view = await page.evaluate(() => (window as any).scoreboard);
    expect(view.host.score).toBeGreaterThanOrEqual(0);
    await page.getByRole('button', { name: 'Close session' }).click();
    await expect(page.getByRole('heading', { name: 'Signed out' })).toBeVisible();
    await createDraft(page, { publish: true });
  });
}
