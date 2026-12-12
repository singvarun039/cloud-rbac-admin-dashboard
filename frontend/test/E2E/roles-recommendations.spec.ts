import { expect, test, type Page } from '@playwright/test';
import { apiPath, json, jsonError, loginAndOpen, stubAdminSession } from './support/stubs';

const RECOMMENDATIONS = {
  ok: true,
  data: {
    windowDays: 30,
    answer: 'EDITOR and AUDITOR overlap heavily.\nConsider merging them or trimming AUDITOR.',
    sources: [{ key: 'roles', label: 'Role catalog', description: 'Roles and their permissions' }],
    analytics: {
      totalRoles: 3,
      totalDistinctPermissions: 9,
      rolesWithNoPermissions: ['ARCHIVED'],
      broadestRoles: [
        { role: 'ADMIN', permissionCount: 9 },
        { role: 'EDITOR', permissionCount: 4 },
      ],
      overlapPairs: [
        {
          roleA: 'EDITOR',
          roleB: 'AUDITOR',
          sharedPermissions: ['audit.read', 'users.read'],
          overlapCount: 2,
        },
      ],
      auditSignals: [],
      roleAuditVisible: true,
    },
  },
  requestId: 'req-role-recommendations',
};

async function stubRolesList(page: Page) {
  const roles = [
    { id: 'role-admin', name: 'ADMIN', description: 'Full system access', permissionCount: 9 },
    { id: 'role-editor', name: 'EDITOR', description: 'Edits users', permissionCount: 4 },
  ];
  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) =>
      json(route, {
        ok: true,
        data: { roles, page: 1, limit: 10, total: roles.length, totalPages: 1 },
        requestId: 'req-roles',
      })
  );
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
  await stubRolesList(page);
});

test('admin can open AI role recommendations and loads them only once', async ({ page }) => {
  const windows: string[] = [];
  await page.route('**/api/ai/role-recommendations**', (route) => {
    windows.push(new URL(route.request().url()).searchParams.get('windowDays') ?? '');
    return json(route, RECOMMENDATIONS);
  });

  await loginAndOpen(page, 'Roles', /\/roles$/);
  await expect(page.getByRole('row', { name: /EDITOR/ })).toBeVisible();
  // Recommendations are fetched lazily, not with the page.
  expect(windows).toHaveLength(0);

  await page.getByRole('button', { name: 'AI Recommendations' }).click();
  const drawer = page.getByRole('dialog', { name: 'AI role recommendations' });
  await expect(drawer).toBeVisible();

  await expect(drawer).toContainText('Consider merging them or trimming AUDITOR.');
  await expect(drawer.getByText('Distinct permissions').locator('..')).toContainText('9');
  await expect(drawer.getByText('Roles with no permissions').locator('..')).toContainText('1');
  await expect(drawer.getByText('High-overlap pairs').locator('..')).toContainText('1');
  await expect(drawer.getByText('EDITOR x AUDITOR')).toBeVisible();
  await expect(drawer.getByText('Shared permissions: 2')).toBeVisible();
  await expect(drawer.getByText('9 permissions')).toBeVisible();
  await expect(drawer.getByText('Role catalog', { exact: true })).toBeVisible();
  expect(windows).toEqual(['30']);

  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(drawer).not.toBeVisible();

  // Reopening reuses the loaded result instead of calling the AI again.
  await page.getByRole('button', { name: 'AI Recommendations' }).click();
  await expect(drawer).toContainText('Consider merging them or trimming AUDITOR.');
  expect(windows).toHaveLength(1);

  await drawer.getByRole('button', { name: 'Refresh recommendations' }).click();
  await expect.poll(() => windows.length).toBe(2);
});

test('role recommendations show an error and recover on refresh', async ({ page }) => {
  let failNext = true;
  await page.route('**/api/ai/role-recommendations**', (route) => {
    if (failNext) {
      return jsonError(route, 503, 'AI_UNAVAILABLE', 'AI provider is not configured.');
    }
    return json(route, RECOMMENDATIONS);
  });

  await loginAndOpen(page, 'Roles', /\/roles$/);
  await page.getByRole('button', { name: 'AI Recommendations' }).click();
  const drawer = page.getByRole('dialog', { name: 'AI role recommendations' });

  await expect(drawer.getByRole('alert')).toContainText('AI provider is not configured.');
  await expect(drawer).toContainText('No recommendation summary yet.');
  await expect(drawer).toContainText('No overlap analysis available yet.');

  failNext = false;
  await drawer.getByRole('button', { name: 'Refresh recommendations' }).click();

  await expect(drawer.getByRole('alert')).toHaveCount(0);
  await expect(drawer).toContainText('Consider merging them or trimming AUDITOR.');
});
