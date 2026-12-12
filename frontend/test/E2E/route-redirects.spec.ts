import { expect, test, type Page } from '@playwright/test';
import { apiPath, json, stubAdminSession } from './support/stubs';

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);

  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) =>
      json(route, {
        ok: true,
        data: {
          roles: [
            {
              id: 'role-admin',
              name: 'ADMIN',
              description: 'Full system access',
              permissionCount: 9,
            },
          ],
          page: 1,
          limit: 10,
          total: 1,
          totalPages: 1,
        },
        requestId: 'req-roles',
      })
  );
});

async function submitLogin(page: Page) {
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
}

test('opening a protected page while signed out returns there after login', async ({ page }) => {
  await page.goto('/roles');

  // ProtectedRoute sends the visitor to login and remembers where they were going.
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  await submitLogin(page);

  await expect(page).toHaveURL(/\/roles$/);
  await expect(page.getByRole('banner').getByText('Roles', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ADMIN', exact: true })).toBeVisible();
});

test('an unknown route redirects to the dashboard', async ({ page }) => {
  await page.goto('/login');
  await submitLogin(page);
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/this-page-does-not-exist');

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Total Users', { exact: true })).toBeVisible();
});
