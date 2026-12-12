import { expect, test, type Page, type Route } from '@playwright/test';
import {
  apiPath,
  json,
  jsonError,
  loginAndOpen,
  openRowAction,
  stubAdminSession,
} from './support/stubs';

// The server rejects a role write. The user must see the server's message, the dialog
// must stay open so they can retry or cancel, and the role must stay as it was.

const SUPPORT_PERMISSIONS = [{ id: 'perm-users-read', key: 'users.read' }];

const ROLES = [
  {
    id: 'role-support',
    name: 'SUPPORT',
    description: 'Handles customer tickets',
    permissions: SUPPORT_PERMISSIONS,
    permissionCount: SUPPORT_PERMISSIONS.length,
  },
];

type WriteHandler = (route: Route) => Promise<void>;

// Stubs a read-only roles list and permission catalog, and hands every role write to `onWrite`.
async function stubRolesApi(page: Page, onWrite: WriteHandler) {
  const writes: string[] = [];

  await page.route(
    apiPath((p) => p === '/api/permissions'),
    (route) =>
      json(route, {
        ok: true,
        data: {
          permissions: [
            { id: 'perm-users-read', key: 'users.read', description: 'Read users' },
            { id: 'perm-roles-write', key: 'roles.write', description: 'Write roles' },
          ],
        },
        requestId: 'req-permissions',
      })
  );

  await page.route(
    apiPath((p) => p === '/api/roles' || p.startsWith('/api/roles/')),
    (route) => {
      const request = route.request();
      if (request.method() === 'GET') {
        return json(route, {
          ok: true,
          data: { roles: ROLES, page: 1, limit: 10, total: ROLES.length, totalPages: 1 },
          requestId: 'req-roles',
        });
      }
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
      return onWrite(route);
    }
  );

  return writes;
}

const actionFailedToast = (page: Page, message: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: 'Action failed' }).filter({
    hasText: message,
  });

async function openAssignPermissions(page: Page) {
  await openRowAction(page, /SUPPORT/, /Assign Permissions/i);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: /Assign permissions: SUPPORT/i })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
});

test('a failed permission save shows the error and leaves the role permissions unchanged', async ({
  page,
}) => {
  const message = 'Permission service is unavailable';
  const writes = await stubRolesApi(page, (route) =>
    jsonError(route, 500, 'INTERNAL_ERROR', message)
  );
  await loginAndOpen(page, 'Roles', /\/roles$/);
  await openAssignPermissions(page);
  await expect(page.getByText('Selected: 1').first()).toBeVisible();

  await page
    .locator('label')
    .filter({ hasText: 'roles.write' })
    .locator('input[type="checkbox"]')
    .check();
  const save = page.getByRole('button', { name: 'Save' });
  await save.click();

  // The editor stays open with the user's selection, ready to retry.
  await expect(actionFailedToast(page, message)).toBeVisible();
  await expect(page.getByRole('heading', { name: /Assign permissions: SUPPORT/i })).toBeVisible();
  await expect(page.getByText('Selected: 2').first()).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(page.getByText('Permissions updated.', { exact: true })).toHaveCount(0);
  expect(writes).toEqual(['POST /api/roles/role-support/permissions']);

  // Closing and reopening shows the role's permissions as they were.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: /Assign permissions: SUPPORT/i })).toBeHidden();
  await openAssignPermissions(page);
  await expect(page.getByText('Selected: 1').first()).toBeVisible();
  await expect(
    page.locator('label').filter({ hasText: 'roles.write' }).locator('input[type="checkbox"]')
  ).not.toBeChecked();
});

test('a forbidden rename shows the message inside the dialog and keeps the role name', async ({
  page,
}) => {
  const message = 'Cannot rename a system role';
  const writes = await stubRolesApi(page, (route) => jsonError(route, 403, 'FORBIDDEN', message));
  await loginAndOpen(page, 'Roles', /\/roles$/);

  await openRowAction(page, /SUPPORT/, 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit role' });
  await dialog.getByPlaceholder('e.g. ADMIN').fill('PUBLISHER');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog.getByRole('alert')).toHaveText(message);
  await expect(actionFailedToast(page, message)).toBeVisible();
  await expect(dialog.getByPlaceholder('e.g. ADMIN')).toHaveValue('PUBLISHER');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();
  await expect(page.getByText('Role updated.', { exact: true })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('SUPPORT', { exact: true })).toBeVisible();
  await expect(page.getByText('PUBLISHER', { exact: true })).toHaveCount(0);
  expect(writes).toEqual(['PATCH /api/roles/role-support']);

  // Reopening starts clean, without the previous error.
  await openRowAction(page, /SUPPORT/, 'Edit');
  await expect(dialog.getByPlaceholder('e.g. ADMIN')).toHaveValue('SUPPORT');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('a failed delete shows the error on the page and keeps the role listed', async ({ page }) => {
  const message = 'Role is still assigned to users';
  const writes = await stubRolesApi(page, (route) =>
    jsonError(route, 500, 'INTERNAL_ERROR', message)
  );
  await loginAndOpen(page, 'Roles', /\/roles$/);

  await openRowAction(page, /SUPPORT/, 'Delete');
  const dialog = page.getByRole('alertdialog', { name: 'Delete role permanently?' });
  await dialog.getByPlaceholder('SUPPORT').fill('SUPPORT');
  await dialog.getByRole('button', { name: 'Delete permanently' }).click();

  // The confirm dialog closes, and the page explains why the role is still there.
  await expect(dialog).toBeHidden();
  await expect(actionFailedToast(page, message)).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
  await expect(page.getByText('Role deleted permanently.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('row', { name: /SUPPORT/ })).toBeVisible();
  expect(writes).toEqual(['DELETE /api/roles/role-support/permanent']);
});
