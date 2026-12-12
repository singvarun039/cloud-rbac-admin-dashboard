import { expect, test } from '@playwright/test';
import { apiPath, json, loginAndOpen, openRowAction, stubAdminSession } from './support/stubs';

const ROLES = [
  {
    id: 'role-auditor',
    name: 'AUDITOR',
    description: 'Reads audit logs',
    permissions: [
      { id: 'perm-audit-read', key: 'audit.read' },
      { id: 'perm-users-read', key: 'users.read' },
    ],
    permissionCount: 2,
  },
  {
    id: 'role-support',
    name: 'SUPPORT',
    description: null,
    permissionCount: 3,
  },
];

test('admin can view role details with permissions, a missing description and a count only', async ({
  page,
}) => {
  await stubAdminSession(page);
  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) =>
      json(route, {
        ok: true,
        data: { roles: ROLES, page: 1, limit: 10, total: ROLES.length, totalPages: 1 },
        requestId: 'req-roles',
      })
  );

  await loginAndOpen(page, 'Roles', /\/roles$/);

  await openRowAction(page, /AUDITOR/, 'View');
  let sheet = page.getByRole('dialog', { name: 'Role details' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Reads audit logs')).toBeVisible();
  await expect(sheet.getByText('audit.read', { exact: true })).toBeVisible();
  await expect(sheet.getByText('users.read', { exact: true })).toBeVisible();

  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();

  await openRowAction(page, /SUPPORT/, 'View');
  sheet = page.getByRole('dialog', { name: 'Role details' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('SUPPORT').first()).toBeVisible();
  await expect(sheet.getByText('—', { exact: true })).toBeVisible();
  await expect(sheet.getByText('3 permissions (load role for details)')).toBeVisible();
  await expect(sheet.getByText('audit.read', { exact: true })).toHaveCount(0);
});
