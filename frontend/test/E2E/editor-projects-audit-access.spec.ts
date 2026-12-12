import { expect, test } from '@playwright/test';
import { apiPath, json, loginAndOpen, openRowAction, stubAdminSession } from './support/stubs';

// Matches the seeded EDITOR role (see editor-users-access.spec.ts).
const EDITOR_PERMISSIONS = [
  'users.read',
  'users.edit',
  'projects.read',
  'projects.edit',
  'audit.read',
  'roles.read',
  'permissions.read',
];

const PROJECTS = [
  {
    id: 'project-1',
    name: 'Platform Core',
    ownerId: 'user-1',
    isArchived: false,
    createdAt: '2026-04-09T10:00:00.000Z',
    updatedAt: '2026-04-11T10:00:00.000Z',
  },
];

const LOGS = [
  {
    id: 'log-1',
    createdAt: '2026-04-11T09:00:00.000Z',
    action: 'USER_UPDATED',
    actorUserId: 'user-2',
    actor: { id: 'user-2', email: 'rbac_editor@rbac.local', name: 'Editor' },
    entityType: 'user',
    entityId: 'user-3',
    requestId: 'req-user-updated-1',
    meta: { fields: ['name'] },
    ipAddress: '10.0.0.2',
    userAgent: 'Mozilla/5.0',
  },
];

test('editor sees every page in the navigation', async ({ page }) => {
  await stubAdminSession(page, EDITOR_PERMISSIONS);

  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_editor@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);

  for (const name of ['Users', 'Roles', 'Projects', 'Audit Logs']) {
    await expect(page.getByRole('link', { name })).toBeVisible();
  }
});

test('editor can open the projects page', async ({ page }) => {
  await stubAdminSession(page, EDITOR_PERMISSIONS);
  await page.route(
    apiPath((p) => p === '/api/projects'),
    (route) =>
      json(route, {
        ok: true,
        data: { items: PROJECTS, meta: { page: 1, limit: 10, total: 1, hasNext: false } },
        requestId: 'req-projects',
      })
  );

  await loginAndOpen(page, 'Projects', /\/projects$/);

  await expect(page.getByText('Platform Core', { exact: true })).toBeVisible();
  await expect(page.getByText('Forbidden (403)', { exact: true })).toHaveCount(0);
});

test('editor can open the audit logs page and view a log', async ({ page }) => {
  await stubAdminSession(page, EDITOR_PERMISSIONS);
  await page.route(
    apiPath((p) => p === '/api/audit-logs'),
    (route) =>
      json(route, {
        ok: true,
        data: { items: LOGS, meta: { page: 1, limit: 10, total: 1, hasNext: false } },
        requestId: 'req-audit-logs',
      })
  );

  await loginAndOpen(page, 'Audit Logs', /\/audit-logs$/);

  await expect(page.getByText('Forbidden (403)', { exact: true })).toHaveCount(0);
  await openRowAction(page, /USER_UPDATED/, 'View');
  const sheet = page.getByRole('dialog', { name: 'Audit log details' });
  await expect(sheet.getByText('rbac_editor@rbac.local (Editor)')).toBeVisible();
  await expect(sheet.getByText('req-user-updated-1').first()).toBeVisible();
});
