import { expect, test } from '@playwright/test';
import { apiPath, json, loginAndOpen, openRowAction, stubAdminSession } from './support/stubs';

// Matches the seeded EDITOR role: it can edit users but not create or delete them.
const EDITOR_PERMISSIONS = [
  'users.read',
  'users.edit',
  'projects.read',
  'projects.edit',
  'audit.read',
  'roles.read',
  'permissions.read',
];

const ROLES = [
  { id: 'role-editor', name: 'EDITOR', description: 'Limited write access', permissionCount: 7 },
  { id: 'role-viewer', name: 'VIEWER', description: 'Read only', permissionCount: 5 },
];

test('editor can edit users but cannot create, deactivate or delete them', async ({ page }) => {
  const updates: unknown[] = [];
  const users = [
    {
      id: 'user-viewer',
      name: 'Viewer User',
      email: 'rbac_viewer@rbac.local',
      status: 'ACTIVE',
      roles: [{ id: 'role-viewer', name: 'VIEWER' }],
      roleId: 'role-viewer',
      roleName: 'VIEWER',
      createdAt: '2026-04-10T10:00:00.000Z',
      updatedAt: '2026-04-11T10:00:00.000Z',
    },
  ];

  await stubAdminSession(page, EDITOR_PERMISSIONS);

  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) =>
      json(route, {
        ok: true,
        data: { roles: ROLES, page: 1, limit: 100, total: ROLES.length, totalPages: 1 },
        requestId: 'req-roles',
      })
  );

  await page.route(
    apiPath((p) => p === '/api/users' || p.startsWith('/api/users/')),
    async (route) => {
      const request = route.request();
      if (request.method() === 'GET') {
        return json(route, {
          ok: true,
          data: { items: users, meta: { page: 1, limit: 10, total: users.length, hasNext: false } },
          requestId: 'req-users',
        });
      }
      if (request.method() === 'PATCH') {
        const body = request.postDataJSON() as { name: string };
        updates.push(body);
        users[0] = { ...users[0], ...body };
        return json(route, { ok: true, data: users[0], requestId: 'req-update-user' });
      }
      return route.fallback();
    }
  );

  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByRole('button', { name: 'Create User' })).toBeDisabled();

  await page
    .getByRole('row', { name: /Viewer User/ })
    .getByRole('button', { name: /Action/i })
    .click();
  await expect(page.getByRole('menuitem', { name: 'View' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Deactivate' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await openRowAction(page, /Viewer User/, 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit user' });
  await dialog.locator('input[type="text"]').fill('Viewer Edited');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('User updated.', { exact: true })).toBeVisible();
  await expect(page.getByText('Viewer Edited', { exact: true })).toBeVisible();
  expect(updates).toEqual([
    { name: 'Viewer Edited', email: 'rbac_viewer@rbac.local', status: 'ACTIVE' },
  ]);
});
