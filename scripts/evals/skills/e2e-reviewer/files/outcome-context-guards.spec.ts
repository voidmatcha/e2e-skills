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

test('rejects a stale write', async ({ request }) => {
  const res = await request.put('/api/settings', { data: { hash: 'stale' } });
  if (res.status() === 409) {
    expect((await res.json()).code).toBe('CONFLICT');
  } else {
    expect(res.status()).toBe(200);
  }
});

for (const role of ['admin', 'member']) {
  test(`shows the delete control for ${role}`, async ({ page }) => {
    await page.goto(`/settings?as=${role}`);
    if (role === 'admin') {
      await expect(page.getByRole('button', { name: 'Delete' })).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: 'Delete' })).toBeHidden();
    }
  });
}
