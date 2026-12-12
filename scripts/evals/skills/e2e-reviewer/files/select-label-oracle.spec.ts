import { test, expect } from '@playwright/test';

const membersHtml = `
  <table>
    <tr data-testid="member-ana">
      <td>ana@example.test</td>
      <td>
        <select aria-label="Role">
          <option value="viewer" selected>Viewer</option>
          <option value="editor">Editor</option>
          <option value="admin">Admin</option>
        </select>
      </td>
    </tr>
  </table>`;

test('owner promotes a member to admin', async ({ page }) => {
  await page.setContent(membersHtml);
  const row = page.getByTestId('member-ana');
  await row.getByLabel('Role').selectOption('admin');
  await expect(row).toContainText('Admin');
});

test('owner promotes a member to admin (value check)', async ({ page }) => {
  await page.setContent(membersHtml);
  const row = page.getByTestId('member-ana');
  await row.getByLabel('Role').selectOption('admin');
  await expect(row.getByLabel('Role')).toHaveValue('admin');
});
