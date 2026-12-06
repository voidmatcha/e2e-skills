import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

export async function saveSettings(page: Page) {
  await page.getByRole('button', { name: 'Save' }).click();
  expect(page.getByText('Settings saved')).not.toBeNull();
}

interface Widget {
  locator(selector: string): string | null;
}

export function widgetLabel(widget: Widget) {
  expect(widget.locator('label')).not.toBeNull();
}
