import { expect, test } from '@playwright/test';
import { apiPath, json, jsonError, loginAndOpen, stubAdminSession } from './support/stubs';

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
});

test('users page shows a load error and recovers on retry', async ({ page }) => {
  let fail = true;

  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) => {
      if (fail) return jsonError(route, 500, 'INTERNAL_ERROR', 'Users service unavailable');
      return json(route, {
        ok: true,
        data: {
          items: [
            {
              id: 'user-2',
              name: 'Riya Sharma',
              email: 'riya@rbac.local',
              status: 'ACTIVE',
              roles: [{ id: 'role-viewer', name: 'VIEWER' }],
              createdAt: '2026-04-10T10:00:00.000Z',
              updatedAt: '2026-04-11T10:00:00.000Z',
            },
          ],
          meta: { page: 1, limit: 10, total: 1, hasNext: false },
        },
        requestId: 'req-users',
      });
    }
  );

  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByText('Users service unavailable')).toBeVisible();

  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();

  await expect(page.getByText('Riya Sharma', { exact: true })).toBeVisible();
  await expect(page.getByText('Users service unavailable')).toHaveCount(0);
});

test('users page shows an empty state when no users match', async ({ page }) => {
  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) =>
      json(route, {
        ok: true,
        data: { items: [], meta: { page: 1, limit: 10, total: 0, hasNext: false } },
        requestId: 'req-users-empty',
      })
  );

  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByText('No users found.')).toBeVisible();
  await expect(page.getByText(/Showing 0-0 of 0 users/)).toBeVisible();
});

test('audit logs page shows a load error, recovers on retry, and shows an empty state', async ({
  page,
}) => {
  let fail = true;

  await page.route(
    apiPath((p) => p === '/api/audit-logs'),
    (route) => {
      if (fail) return jsonError(route, 500, 'INTERNAL_ERROR', 'Audit store unavailable');
      return json(route, {
        ok: true,
        data: { items: [], meta: { page: 1, limit: 10, total: 0, hasNext: false } },
        requestId: 'req-audit-empty',
      });
    }
  );

  await loginAndOpen(page, 'Audit Logs', /\/audit-logs$/);
  const alert = page.getByRole('alert').filter({ hasText: 'Failed to load' });
  await expect(alert).toBeVisible();
  await expect(alert.getByText('Audit store unavailable')).toBeVisible();

  fail = false;
  await alert.getByRole('button', { name: 'Retry' }).click();

  await expect(alert).toBeHidden();
  await expect(page.getByText('No audit logs found.')).toBeVisible();
  await expect(page.getByText(/Showing 0-0 of 0 events/)).toBeVisible();
});
