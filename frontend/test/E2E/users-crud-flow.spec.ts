import { expect, test, type Page } from '@playwright/test';
import { apiPath, json, loginAndOpen, openRowAction, stubAdminSession } from './support/stubs';

type MockUser = {
  id: string;
  name: string;
  email: string;
  status: 'ACTIVE' | 'INACTIVE';
  roles: Array<{ id: string; name: string }>;
  roleId?: string;
  roleName?: string;
  createdAt: string;
  updatedAt: string;
};

const ROLES = [
  { id: 'role-admin', name: 'ADMIN', description: 'Full system access', permissionCount: 9 },
  { id: 'role-editor', name: 'EDITOR', description: 'Limited write access', permissionCount: 4 },
  { id: 'role-viewer', name: 'VIEWER', description: 'Read only', permissionCount: 3 },
];

function roleById(id: string) {
  const role = ROLES.find((r) => r.id === id);
  if (!role) throw new Error(`Unknown role ${id}`);
  return role;
}

function makeUser(id: string, name: string, email: string, roleId: string): MockUser {
  const role = roleById(roleId);
  return {
    id,
    name,
    email,
    status: 'ACTIVE',
    roles: [{ id: role.id, name: role.name }],
    roleId: role.id,
    roleName: role.name,
    createdAt: '2026-04-10T10:00:00.000Z',
    updatedAt: '2026-04-11T10:00:00.000Z',
  };
}

type Calls = {
  created: unknown[];
  updated: Array<{ id: string; body: unknown }>;
  deleted: string[];
  deactivated: string[];
};

// Stubs the users and roles APIs with an in-memory store, so the list reflects each write.
async function stubUsersApi(page: Page): Promise<Calls> {
  const users: MockUser[] = [
    makeUser('user-1', 'Admin', 'rbac_admin@rbac.local', 'role-admin'),
    makeUser('user-viewer', 'Viewer User', 'rbac_viewer@rbac.local', 'role-viewer'),
  ];
  const calls: Calls = { created: [], updated: [], deleted: [], deactivated: [] };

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
      const method = request.method();
      const segments = new URL(request.url()).pathname.split('/').filter(Boolean); // api, users, id?, permanent?
      const id = segments[2];

      if (method === 'GET' && !id) {
        return json(route, {
          ok: true,
          data: {
            items: users,
            meta: { page: 1, limit: 10, total: users.length, hasNext: false },
          },
          requestId: 'req-users',
        });
      }

      if (method === 'POST' && !id) {
        const body = request.postDataJSON() as {
          name: string;
          email: string;
          status: MockUser['status'];
          roleId?: string;
        };
        calls.created.push(body);
        const user = {
          ...makeUser(
            `user-${users.length + 1}`,
            body.name,
            body.email,
            body.roleId ?? 'role-viewer'
          ),
          status: body.status,
        };
        users.push(user);
        return json(route, { ok: true, data: user, requestId: 'req-create-user' }, 201);
      }

      const index = users.findIndex((u) => u.id === id);

      if (method === 'PATCH' && index >= 0) {
        const body = request.postDataJSON() as Partial<MockUser>;
        calls.updated.push({ id, body });
        users[index] = { ...users[index], ...body };
        if (body.roleId) {
          const role = roleById(body.roleId);
          users[index] = {
            ...users[index],
            roles: [{ id: role.id, name: role.name }],
            roleName: role.name,
          };
        }
        return json(route, { ok: true, data: users[index], requestId: 'req-update-user' });
      }

      if (method === 'DELETE' && segments[3] === 'permanent' && index >= 0) {
        calls.deleted.push(id);
        users.splice(index, 1);
        return json(route, { ok: true, data: { deleted: true }, requestId: 'req-delete-user' });
      }

      // A plain DELETE soft-deletes: the user stays listed as INACTIVE.
      if (method === 'DELETE' && !segments[3] && index >= 0) {
        calls.deactivated.push(id);
        users[index] = { ...users[index], status: 'INACTIVE' };
        return json(route, { ok: true, data: { deleted: true }, requestId: 'req-deactivate-user' });
      }

      return route.fallback();
    }
  );

  return calls;
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
});

test('admin can create a user and sees validation before the request is sent', async ({ page }) => {
  const calls = await stubUsersApi(page);
  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByText('Viewer User', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Create User' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create user' });
  await expect(dialog).toBeVisible();

  await dialog.locator('input[type="text"]').fill('New Editor');
  await dialog.locator('input[type="email"]').fill('new_editor@rbac.local');
  await dialog.locator('input[type="password"]').fill('short');
  await dialog.getByRole('button', { name: 'Create' }).click();

  await expect(dialog.getByText('Password must be at least 8 characters.')).toBeVisible();
  expect(calls.created).toHaveLength(0);

  await dialog.locator('input[type="password"]').fill('editor@1234');
  await dialog.getByRole('combobox').nth(1).click();
  await page.getByRole('option', { name: 'EDITOR', exact: true }).click();
  await dialog.getByRole('button', { name: 'Create' }).click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('User created.', { exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /New Editor/ })).toContainText(
    'new_editor@rbac.local'
  );

  expect(calls.created).toEqual([
    {
      name: 'New Editor',
      email: 'new_editor@rbac.local',
      password: 'editor@1234',
      status: 'ACTIVE',
      roleId: 'role-editor',
    },
  ]);
});

test('admin can edit a user name and status', async ({ page }) => {
  const calls = await stubUsersApi(page);
  await loginAndOpen(page, 'Users', /\/users$/);

  await openRowAction(page, /Viewer User/, 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit user' });
  await expect(dialog.locator('input[type="email"]')).toHaveValue('rbac_viewer@rbac.local');

  await dialog.locator('input[type="text"]').fill('Viewer Renamed');
  await dialog.getByRole('combobox').first().click();
  await page.getByRole('option', { name: 'INACTIVE', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('User updated.', { exact: true })).toBeVisible();
  const row = page.getByRole('row', { name: /Viewer Renamed/ });
  await expect(row).toContainText('INACTIVE');

  expect(calls.updated).toEqual([
    {
      id: 'user-viewer',
      body: { name: 'Viewer Renamed', email: 'rbac_viewer@rbac.local', status: 'INACTIVE' },
    },
  ]);
});

test('admin can change a user role, and an unchanged role is not sent', async ({ page }) => {
  const calls = await stubUsersApi(page);
  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByRole('row', { name: /Viewer User/ })).toContainText('VIEWER');

  await openRowAction(page, /Viewer User/, 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit user' });
  const roleSelect = dialog.getByRole('combobox').nth(1);
  await expect(roleSelect).toHaveText('VIEWER');

  await roleSelect.click();
  await page.getByRole('option', { name: 'EDITOR', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('User updated.', { exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /Viewer User/ })).toContainText('EDITOR');

  // Saving again without touching the role must not send roleId.
  await openRowAction(page, /Viewer User/, 'Edit');
  await expect(dialog.getByRole('combobox').nth(1)).toHaveText('EDITOR');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).not.toBeVisible();

  expect(calls.updated).toEqual([
    {
      id: 'user-viewer',
      body: {
        name: 'Viewer User',
        email: 'rbac_viewer@rbac.local',
        status: 'ACTIVE',
        roleId: 'role-editor',
      },
    },
    {
      id: 'user-viewer',
      body: { name: 'Viewer User', email: 'rbac_viewer@rbac.local', status: 'ACTIVE' },
    },
  ]);
});

test('admin must type the email to permanently delete a user', async ({ page }) => {
  const calls = await stubUsersApi(page);
  await loginAndOpen(page, 'Users', /\/users$/);

  await openRowAction(page, /Viewer User/, 'Delete');
  const dialog = page.getByRole('alertdialog', { name: 'Delete user permanently?' });
  const confirm = dialog.getByRole('button', { name: 'Delete permanently' });

  await expect(confirm).toBeDisabled();
  await dialog.getByPlaceholder('rbac_viewer@rbac.local').fill('rbac_viewer@rbac');
  await expect(confirm).toBeDisabled();
  await dialog.getByPlaceholder('rbac_viewer@rbac.local').fill('rbac_viewer@rbac.local');
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('User deleted permanently.', { exact: true })).toBeVisible();
  await expect(page.getByText('Viewer User', { exact: true })).toHaveCount(0);
  expect(calls.deleted).toEqual(['user-viewer']);
});

test('admin can deactivate a user after confirming, and cancelling sends nothing', async ({
  page,
}) => {
  const calls = await stubUsersApi(page);
  await loginAndOpen(page, 'Users', /\/users$/);
  const row = page.getByRole('row', { name: /Viewer User/ });
  await expect(row).toContainText('ACTIVE');
  await expect(row).not.toContainText('INACTIVE');

  const dialog = page.getByRole('alertdialog', { name: 'Deactivate user?' });

  // Cancelling closes the dialog without a request.
  await openRowAction(page, /Viewer User/, 'Deactivate');
  await expect(dialog).toContainText('rbac_viewer@rbac.local');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(calls.deactivated).toEqual([]);

  await openRowAction(page, /Viewer User/, 'Deactivate');
  await dialog.getByRole('button', { name: 'Deactivate' }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByText('User deactivated.', { exact: true })).toBeVisible();
  await expect(row).toContainText('INACTIVE');
  expect(calls.deactivated).toEqual(['user-viewer']);
  expect(calls.deleted).toEqual([]);
});

test('admin cannot delete their own account', async ({ page }) => {
  await stubUsersApi(page);
  await loginAndOpen(page, 'Users', /\/users$/);

  await page
    .getByRole('row', { name: /rbac_admin@rbac\.local/ })
    .getByRole('button', { name: /Action/i })
    .click();
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveAttribute('data-disabled', '');
});
