import { expect, test, type Page } from '@playwright/test';
import { json, jsonError, stubAdminSession } from './support/stubs';

const SUMMARY = {
  ok: true,
  data: {
    kpis: { usersTotal: 42, rolesTotal: 7, projectsTotal: 5, auditTotalWindow: 128 },
    auditTrend: [
      { date: '2026-04-10', count: 60 },
      { date: '2026-04-11', count: 68 },
    ],
    recentAudit: [
      {
        id: 'audit-1',
        action: 'USER_CREATED',
        entityType: 'user',
        entityId: 'user-9',
        actorUserId: 'user-1',
        actorEmail: 'rbac_admin@rbac.local',
        createdAt: '2026-04-11T10:00:00.000Z',
      },
      {
        id: 'audit-2',
        action: 'ROLE_UPDATED',
        entityType: 'role',
        entityId: 'role-editor',
        actorUserId: 'user-2',
        actorEmail: 'rbac_editor@rbac.local',
        createdAt: '2026-04-11T11:00:00.000Z',
      },
    ],
  },
  requestId: 'req-dashboard',
};

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);
}

function kpi(page: Page, label: string) {
  // The KPI label and its value share the card header.
  return page.getByText(label, { exact: true }).locator('..');
}

test('dashboard shows KPI totals and recent activity from the summary API', async ({ page }) => {
  const summaryQueries: string[] = [];

  await stubAdminSession(page);
  // Registered after the session stubs, so it takes precedence over their default summary.
  await page.route('**/api/dashboard/summary**', (route) => {
    summaryQueries.push(new URL(route.request().url()).searchParams.get('windowDays') ?? '');
    return json(route, SUMMARY);
  });

  await signIn(page);

  await expect(kpi(page, 'Total Users')).toContainText('42');
  await expect(kpi(page, 'Total Roles')).toContainText('7');
  await expect(kpi(page, 'Total Projects')).toContainText('5');
  await expect(kpi(page, 'Audit Events (14d)')).toContainText('128');

  const recent = page
    .locator('table')
    .filter({ has: page.getByRole('columnheader', { name: 'Event' }) });
  await expect(recent.getByRole('row', { name: /USER_CREATED/ })).toContainText(
    'rbac_admin@rbac.local'
  );
  await expect(recent.getByRole('row', { name: /ROLE_UPDATED/ })).toContainText(
    'rbac_editor@rbac.local'
  );

  expect(summaryQueries[0]).toBe('14');
});

test('dashboard shows an error when the summary fails and recovers on retry', async ({ page }) => {
  let failNext = true;

  await stubAdminSession(page);
  await page.route('**/api/dashboard/summary**', (route) => {
    if (failNext) {
      return jsonError(route, 500, 'INTERNAL_ERROR', 'Summary service unavailable');
    }
    return json(route, SUMMARY);
  });

  await signIn(page);

  const alert = page.getByRole('alert').filter({ hasText: 'Failed to load' });
  await expect(alert).toContainText('Summary service unavailable');

  failNext = false;
  await alert.getByRole('button', { name: 'Retry' }).click();

  await expect(alert).toHaveCount(0);
  await expect(kpi(page, 'Total Users')).toContainText('42');
});

function trendCard(page: Page) {
  // The description sits in the card header; two levels up is the card itself.
  return page.getByText('Daily audit volume over the last 14 days.').locator('../..');
}

function stubTrend(page: Page, auditTrend: unknown) {
  return page.route('**/api/dashboard/summary**', (route) =>
    json(route, { ...SUMMARY, data: { ...SUMMARY.data, auditTrend } })
  );
}

test('audit trend card draws the daily chart from the summary API', async ({ page }) => {
  await stubAdminSession(page);
  // Midday UTC keeps each date on the same calendar day in any time zone the browser uses.
  await stubTrend(page, [
    { date: '2026-04-10T12:00:00.000Z', count: 60 },
    { date: '2026-04-11T12:00:00.000Z', count: 68 },
    { date: '2026-04-12T12:00:00.000Z', count: 41 },
    { date: 42, count: 'bad' }, // malformed points are dropped, not drawn
  ]);

  await signIn(page);

  const card = trendCard(page);
  await expect(card.getByText('Audit activity trend', { exact: true })).toBeVisible();
  await expect(card.locator('.recharts-area-curve')).toHaveCount(1);
  // The X axis labels every other day.
  await expect(card.locator('svg').getByText('Apr 10', { exact: true })).toBeVisible();
  await expect(card.locator('svg').getByText('Apr 12', { exact: true })).toBeVisible();
  await expect(card.getByText('No audit data in this window.')).toHaveCount(0);
});

test('audit trend card shows an empty state for an empty trend', async ({ page }) => {
  await stubAdminSession(page);
  await stubTrend(page, []);

  await signIn(page);

  const card = trendCard(page);
  await expect(card.getByText('No audit data in this window.', { exact: true })).toBeVisible();
  await expect(card.locator('.recharts-area-curve')).toHaveCount(0);
});

test('audit trend card says the trend is unavailable when the API omits it', async ({ page }) => {
  await stubAdminSession(page);
  await stubTrend(page, null);

  await signIn(page);

  const card = trendCard(page);
  await expect(card.getByText('Audit trend is not available.', { exact: true })).toBeVisible();
  await expect(card.locator('.recharts-area-curve')).toHaveCount(0);
});
