import { test } from '@playwright/test';
import { assertProfileResetsToDefault, dismissBanner } from './profile-flow';

test('resets the agent profile to the step default', async ({ page }) => {
  await page.goto('/settings');
  await dismissBanner(page);
  await assertProfileResetsToDefault(page);
});
