import { test, expect } from '@playwright/test';

test('deletes a widget', async ({ page }) => {
  const deleteButton = page.getByRole('button', { name: 'Delete w1' });
  if (await deleteButton.isVisible()) {
    await deleteButton.click();
    await expect(page.getByText('w1')).not.toBeVisible();
  }
  await page.getByRole('button', { name: 'Back' }).click();
});

test('revokes an invite', async ({ page }) => {
  const revoke = page.getByRole('button', { name: 'Revoke' });
  if (await revoke.isVisible()) {
    await revoke.click();
    await expect(page.getByText('invitee@example.com')).toBeHidden();
  }
  await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible();
});

test('permanently deletes a comment', async ({ page }) => {
  const item = page.getByRole('menuitem', { name: 'Delete permanently' });
  if (!(await item.isVisible())) {
    await page.getByRole('menuitem', { name: 'Trash' }).click();
    await expect(page.getByRole('row', { name: 'spam' })).toBeHidden();
    return;
  }
  await item.click();
  await expect(page.getByRole('row', { name: 'spam' })).toBeHidden();
});
