import { expect, test, type Page } from '@playwright/test';
import {
  apiPath,
  json,
  jsonError,
  loginAndOpen,
  openRowAction,
  stubAdminSession,
} from './support/stubs';

type MockRole = {
  id: string;
  name: string;
  description: string | null;
  permissionCount: number;
};

type Calls = {
  created: unknown[];
  updated: Array<{ id: string; body: unknown }>;
  deleted: string[];
};

// Stubs the roles API with an in-memory store. Creating a role named "ADMIN" returns 409.
async function stubRolesApi(page: Page): Promise<Calls> {
  const roles: MockRole[] = [
    { id: 'role-admin', name: 'ADMIN', description: 'Full system access', permissionCount: 9 },
    { id: 'role-auditor', name: 'AUDITOR', description: 'Reads audit logs', permissionCount: 1 },
  ];
  const calls: Calls = { created: [], updated: [], deleted: [] };

  await page.route(
    apiPath((p) => p === '/api/roles' || p.startsWith('/api/roles/')),
    async (route) => {
      const request = route.request();
      const method = request.method();
      const segments = new URL(request.url()).pathname.split('/').filter(Boolean); // api, roles, id?, permanent?
      const id = segments[2];

      if (method === 'GET' && !id) {
        return json(route, {
          ok: true,
          data: { roles, page: 1, limit: 10, total: roles.length, totalPages: 1 },
          requestId: 'req-roles',
        });
      }

      if (method === 'POST' && !id) {
        const body = request.postDataJSON() as { name: string; description?: string };
        calls.created.push(body);
        if (roles.some((r) => r.name === body.name)) {
          return jsonError(route, 409, 'CONFLICT', 'Role name already exists');
        }
        const role = {
          id: `role-${body.name.toLowerCase()}`,
          name: body.name,
          description: body.description ?? null,
          permissionCount: 0,
        };
        roles.push(role);
        return json(route, { ok: true, data: { role }, requestId: 'req-create-role' }, 201);
      }

      const index = roles.findIndex((r) => r.id === id);

      if (method === 'PATCH' && index >= 0) {
        const body = request.postDataJSON() as { name: string; description: string };
        calls.updated.push({ id, body });
        roles[index] = { ...roles[index], name: body.name, description: body.description || null };
        return json(route, {
          ok: true,
          data: { role: roles[index] },
          requestId: 'req-update-role',
        });
      }

      if (method === 'DELETE' && segments[3] === 'permanent' && index >= 0) {
        calls.deleted.push(id);
        roles.splice(index, 1);
        return json(route, { ok: true, data: { deleted: true }, requestId: 'req-delete-role' });
      }

      return route.fallback();
    }
  );

  return calls;
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
});

test('admin can create a role and sees a conflict for a duplicate name', async ({ page }) => {
  const calls = await stubRolesApi(page);
  await loginAndOpen(page, 'Roles', /\/roles$/);
  await expect(page.getByText('AUDITOR', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Create Role' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create role' });
  const nameInput = dialog.getByPlaceholder('e.g. ADMIN');

  await nameInput.fill('ADMIN');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog.getByText('Role name already exists.')).toBeVisible();

  await nameInput.fill('SUPPORT');
  await dialog.getByPlaceholder('Optional').fill('Handles customer tickets');
  await dialog.getByRole('button', { name: 'Create' }).click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('Role created.', { exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /SUPPORT/ })).toContainText(
    'Handles customer tickets'
  );

  expect(calls.created).toEqual([
    { name: 'ADMIN' },
    { name: 'SUPPORT', description: 'Handles customer tickets' },
  ]);
});

test('admin can rename a role and clear its description', async ({ page }) => {
  const calls = await stubRolesApi(page);
  await loginAndOpen(page, 'Roles', /\/roles$/);

  await openRowAction(page, /AUDITOR/, 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit role' });
  await expect(dialog.getByPlaceholder('e.g. ADMIN')).toHaveValue('AUDITOR');
  await expect(dialog.getByPlaceholder('Optional')).toHaveValue('Reads audit logs');

  await dialog.getByPlaceholder('e.g. ADMIN').fill('COMPLIANCE');
  await dialog.getByPlaceholder('Optional').fill('');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('Role updated.', { exact: true })).toBeVisible();
  await expect(page.getByText('COMPLIANCE', { exact: true })).toBeVisible();
  await expect(page.getByText('AUDITOR', { exact: true })).toHaveCount(0);

  expect(calls.updated).toEqual([
    { id: 'role-auditor', body: { name: 'COMPLIANCE', description: '' } },
  ]);
});

test('admin must type the role name to delete it, and system roles cannot be deleted', async ({
  page,
}) => {
  const calls = await stubRolesApi(page);
  await loginAndOpen(page, 'Roles', /\/roles$/);

  await page
    .getByRole('row', { name: /ADMIN/ })
    .getByRole('button', { name: /Action/i })
    .click();
  await expect(page.getByRole('menuitem', { name: 'Delete (system role)' })).toHaveAttribute(
    'data-disabled',
    ''
  );
  await page.keyboard.press('Escape');

  await openRowAction(page, /AUDITOR/, 'Delete');
  const dialog = page.getByRole('alertdialog', { name: 'Delete role permanently?' });
  const confirm = dialog.getByRole('button', { name: 'Delete permanently' });

  await expect(confirm).toBeDisabled();
  // Only the exact name enables the button: wrong case or a partial name does not.
  await dialog.getByPlaceholder('AUDITOR').fill('auditor');
  await expect(confirm).toBeDisabled();
  await dialog.getByPlaceholder('AUDITOR').fill('AUDIT');
  await expect(confirm).toBeDisabled();
  await dialog.getByPlaceholder('AUDITOR').fill('AUDITOR');
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('Role deleted permanently.', { exact: true })).toBeVisible();
  await expect(page.getByText('AUDITOR', { exact: true })).toHaveCount(0);
  expect(calls.deleted).toEqual(['role-auditor']);
});
