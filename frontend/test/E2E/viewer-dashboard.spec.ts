import { expect, test } from '@playwright/test';
import { json, stubAdminSession } from './support/stubs';

// A role without audit.read: the dashboard must not load audit insights or show audit data.
const VIEWER_PERMISSIONS = ['users.read', 'projects.read'];

test('viewer without audit access sees KPIs but no audit data, and audit insights are never requested', async ({
  page,
}) => {
  let insightsCalls = 0;

  await stubAdminSession(page, VIEWER_PERMISSIONS);
  // The backend leaves out audit data for this role.
  await page.route('**/api/dashboard/summary**', (route) =>
    json(route, {
      ok: true,
      data: {
        kpis: { usersTotal: 3, rolesTotal: 3, projectsTotal: 4, auditTotalWindow: 12 },
        auditTrend: null,
        recentAudit: null,
      },
      requestId: 'req-dashboard-viewer',
    })
  );
  await page.route('**/api/ai/audit-insights**', (route) => {
    insightsCalls += 1;
    return json(route, { ok: false, error: { code: 'FORBIDDEN', message: 'Forbidden' } }, 403);
  });

  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_viewer@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);

  await expect(page.getByText('Total Users')).toBeVisible();
  await expect(page.getByText('Audit trend is not available.')).toBeVisible();
  await expect(page.getByText('Recent activity is not available.')).toBeVisible();
  await expect(page.getByText('No summary available yet.')).toBeVisible();
  await expect(page.getByText('Insights unavailable')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ask assistant' })).toBeVisible();

  // Give any stray effect time to fire before checking nothing was requested.
  await page.waitForLoadState('networkidle');
  expect(insightsCalls).toBe(0);
});

test('insights stay off without audit.read even if the summary includes audit data', async ({
  page,
}) => {
  let insightsCalls = 0;

  // The default summary stub returns a trend and recent activity.
  await stubAdminSession(page, VIEWER_PERMISSIONS);
  await page.route('**/api/ai/audit-insights**', (route) => {
    insightsCalls += 1;
    return json(route, { ok: true, data: {}, requestId: 'req-insights' });
  });

  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_viewer@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);

  await expect(page.getByText('Total Users')).toBeVisible();
  await expect(page.getByText('No summary available yet.')).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(insightsCalls).toBe(0);
});
