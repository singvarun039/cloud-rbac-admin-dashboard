import { expect, test, type Page, type Route } from '@playwright/test';
import { apiPath, json, loginAndOpen, openRowAction, stubAdminSession } from './support/stubs';

// The server rejects a create or edit that passed the form's own checks. The user must
// see the server's message, keep what they typed, and be able to fix it and try again.

const ROLES = [
  { id: 'role-admin', name: 'ADMIN', description: 'Full system access', permissionCount: 9 },
  { id: 'role-viewer', name: 'VIEWER', description: 'Read only', permissionCount: 3 },
];

const VIEWER = {
  id: 'user-viewer',
  name: 'Viewer User',
  email: 'rbac_viewer@rbac.local',
  status: 'ACTIVE',
  roles: [{ id: 'role-viewer', name: 'VIEWER' }],
  roleId: 'role-viewer',
  roleName: 'VIEWER',
  createdAt: '2026-04-10T10:00:00.000Z',
  updatedAt: '2026-04-11T10:00:00.000Z',
};

type WriteHandler = (route: Route, body: Record<string, unknown>) => Promise<void>;

// Stubs the users list with one user and hands every POST or PATCH to `onWrite`.
async function stubUsersApi(page: Page, onWrite: WriteHandler) {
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
    (route) => {
      const request = route.request();
      if (request.method() === 'GET') {
        return json(route, {
          ok: true,
          data: { items: [VIEWER], meta: { page: 1, limit: 10, total: 1, hasNext: false } },
          requestId: 'req-users',
        });
      }
      return onWrite(route, request.postDataJSON() as Record<string, unknown>);
    }
  );
}

function errorBody(code: string, message: string, details?: unknown) {
  return {
    ok: false,
    error: { code, message, ...(details ? { details } : {}) },
    requestId: `req-${code}`,
  };
}

const actionFailedToast = (page: Page) =>
  page.locator('[data-sonner-toast]').filter({ hasText: 'Action failed' });

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
});

test('a server validation error on create shows the field message and keeps the form', async ({
  page,
}) => {
  const attempts: Array<Record<string, unknown>> = [];
  await stubUsersApi(page, (route, body) => {
    attempts.push(body);
    if (attempts.length === 1) {
      return json(
        route,
        errorBody('VALIDATION_ERROR', 'Invalid request body', {
          issues: [{ path: 'email', message: 'Email domain is not allowed' }],
        }),
        400
      );
    }
    return json(route, { ok: true, data: { ...VIEWER, id: 'user-new' }, requestId: 'r' }, 201);
  });
  await loginAndOpen(page, 'Users', /\/users$/);

  await page.getByRole('button', { name: 'Create User' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create user' });
  await dialog.getByLabel('Name').fill('Blocked Domain');
  await dialog.getByLabel('Email').fill('someone@blocked.example');
  await dialog.getByLabel('Password', { exact: true }).fill('blocked@1234');
  await dialog.getByRole('button', { name: 'Create' }).click();

  // The first validation issue is shown with its field, inside the dialog and in a toast.
  const message = 'email: Email domain is not allowed';
  await expect(dialog.getByRole('alert')).toHaveText(message);
  await expect(actionFailedToast(page)).toContainText(message);

  // The dialog stays open with everything the user typed.
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Name')).toHaveValue('Blocked Domain');
  await expect(dialog.getByLabel('Email')).toHaveValue('someone@blocked.example');
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeEnabled();

  await dialog.getByLabel('Email').fill('someone@rbac.local');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('User created.', { exact: true })).toBeVisible();
  // The rejected attempt left no error behind on the page.
  await expect(page.getByRole('alert').filter({ hasText: message })).toHaveCount(0);

  expect(attempts.map((a) => a.email)).toEqual(['someone@blocked.example', 'someone@rbac.local']);
});

test('a duplicate email on create is shown inside the dialog', async ({ page }) => {
  await stubUsersApi(page, (route) =>
    json(route, errorBody('CONFLICT', 'Email already registered'), 409)
  );
  await loginAndOpen(page, 'Users', /\/users$/);

  await page.getByRole('button', { name: 'Create User' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create user' });
  await dialog.getByLabel('Name').fill('Duplicate');
  await dialog.getByLabel('Email').fill('rbac_viewer@rbac.local');
  await dialog.getByLabel('Password', { exact: true }).fill('duplicate@1234');
  await dialog.getByRole('button', { name: 'Create' }).click();

  await expect(dialog.getByRole('alert')).toHaveText('Email already exists.');
  await expect(dialog).toBeVisible();
  await expect(actionFailedToast(page)).toHaveCount(0);
});

test('a server rule rejecting an edit shows its message and leaves the user unchanged', async ({
  page,
}) => {
  const attempts: Array<Record<string, unknown>> = [];
  await stubUsersApi(page, (route, body) => {
    attempts.push(body);
    return json(
      route,
      errorBody('UNPROCESSABLE_ENTITY', 'Cannot deactivate the last active admin'),
      422
    );
  });
  await loginAndOpen(page, 'Users', /\/users$/);

  await openRowAction(page, /Viewer User/, 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit user' });
  await dialog.getByLabel('Status').click();
  await page.getByRole('option', { name: 'INACTIVE', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();

  const message = 'Cannot deactivate the last active admin';
  await expect(dialog.getByRole('alert')).toHaveText(message);
  await expect(actionFailedToast(page)).toContainText(message);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Status')).toHaveText('INACTIVE');
  await expect(page.getByText('User updated.', { exact: true })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row', { name: /Viewer User/ })).not.toContainText('INACTIVE');
  await expect(page.getByRole('alert').filter({ hasText: message })).toHaveCount(0);
  expect(attempts).toHaveLength(1);
});

test('a duplicate email on edit is shown inside the dialog', async ({ page }) => {
  await stubUsersApi(page, (route) =>
    json(route, errorBody('CONFLICT', 'Email already registered'), 409)
  );
  await loginAndOpen(page, 'Users', /\/users$/);

  await openRowAction(page, /Viewer User/, 'Edit');
  const dialog = page.getByRole('dialog', { name: 'Edit user' });
  await dialog.getByLabel('Email').fill('rbac_admin@rbac.local');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog.getByRole('alert')).toHaveText('Email already exists.');
  await expect(dialog).toBeVisible();
  await expect(actionFailedToast(page)).toHaveCount(0);
});
