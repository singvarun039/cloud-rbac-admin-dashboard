import { expect, test } from '@playwright/test';
import { apiPath, json, loginAndOpen, openRowAction, stubAdminSession } from './support/stubs';

const LOGS = [
  {
    id: 'log-1',
    createdAt: '2026-04-11T09:00:00.000Z',
    action: 'LOGIN_SUCCESS',
    actorUserId: 'user-1',
    actor: { id: 'user-1', email: 'rbac_admin@rbac.local', name: 'Admin' },
    entityType: 'user',
    entityId: 'user-1',
    requestId: 'req-login-1',
    meta: { method: 'password' },
    ipAddress: '10.0.0.1',
    userAgent: 'Mozilla/5.0',
  },
  {
    id: 'log-2',
    createdAt: '2026-04-11T10:00:00.000Z',
    action: 'ROLE_CREATED',
    actorUserId: 'user-1',
    actor: { id: 'user-1', email: 'rbac_admin@rbac.local', name: 'Admin' },
    entityType: 'role',
    entityId: 'role-support',
    requestId: 'req-role-created-1',
    meta: { name: 'SUPPORT' },
    ipAddress: '10.0.0.1',
    userAgent: 'Mozilla/5.0',
  },
];

test('admin can filter audit logs by action and open the log details', async ({ page }) => {
  const queries: Array<Record<string, string>> = [];

  await stubAdminSession(page);
  await page.route(
    apiPath((p) => p === '/api/audit-logs'),
    (route) => {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      queries.push(params);
      const items = params.action ? LOGS.filter((l) => l.action === params.action) : LOGS;
      return json(route, {
        ok: true,
        data: { items, meta: { page: 1, limit: 10, total: items.length, hasNext: false } },
        requestId: 'req-audit-logs',
      });
    }
  );

  await loginAndOpen(page, 'Audit Logs', /\/audit-logs$/);
  await expect(page.getByRole('cell', { name: 'LOGIN_SUCCESS', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'ROLE_CREATED', exact: true })).toBeVisible();

  await page.getByRole('combobox', { name: 'Action' }).click();
  await page.getByRole('option', { name: 'ROLE_CREATED', exact: true }).click();
  await page.getByRole('button', { name: 'Apply Filters' }).click();

  await expect(page.getByRole('cell', { name: 'LOGIN_SUCCESS', exact: true })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'ROLE_CREATED', exact: true })).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ action: 'ROLE_CREATED' });

  await openRowAction(page, /ROLE_CREATED/, 'View');
  const sheet = page.getByRole('dialog', { name: 'Audit log details' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('rbac_admin@rbac.local (Admin)')).toBeVisible();
  await expect(sheet.getByText('req-role-created-1').first()).toBeVisible();
  await expect(sheet.getByText('10.0.0.1')).toBeVisible();
});
