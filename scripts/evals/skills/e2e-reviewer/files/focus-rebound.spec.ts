import { test, expect } from '@playwright/test';
const rebound = test.only.bind(null);
rebound('focused', async ({ page }) => { await expect(page).toHaveTitle('Home'); });
const scenario = { only: (label: string) => label.trim() }, other = scenario.only.bind({});
other('not a focus', async () => {});
test('plain', async ({ page }) => { await expect(page).toHaveTitle('Home'); });
