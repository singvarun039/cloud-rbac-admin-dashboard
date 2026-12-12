import { expect, test, type Page } from '@playwright/test';
import { apiPath, json, loginAndOpen, stubAdminSession } from './support/stubs';

const TOTAL = 23;

const ALL_LOGS = Array.from({ length: TOTAL }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `log-${n}`,
    createdAt: '2026-04-11T09:00:00.000Z',
    action: 'USER_UPDATED',
    actorUserId: 'user-1',
    actor: { id: 'user-1', email: 'rbac_admin@rbac.local', name: 'Admin' },
    entityType: 'user',
    entityId: `entity-${n}`,
    requestId: `req-audit-${n}`,
    meta: {},
    ipAddress: '10.0.0.1',
    userAgent: 'Mozilla/5.0',
  };
});

// Serves the audit logs list with paging; any filter beyond page/limit returns only the first log.
async function stubAuditLogs(page: Page) {
  const queries: Array<Record<string, string>> = [];

  await page.route(
    apiPath((p) => p === '/api/audit-logs'),
    (route) => {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      queries.push(params);

      const pageNo = Number(params.page ?? '1');
      const limit = Number(params.limit ?? '10');
      const filtered = Object.keys(params).some((k) => k !== 'page' && k !== 'limit');
      const source = filtered ? ALL_LOGS.slice(0, 1) : ALL_LOGS;
      const items = source.slice((pageNo - 1) * limit, pageNo * limit);

      return json(route, {
        ok: true,
        data: {
          items,
          meta: {
            page: pageNo,
            limit,
            total: source.length,
            hasNext: pageNo * limit < source.length,
          },
        },
        requestId: 'req-audit-logs',
      });
    }
  );

  return queries;
}

// The row whose request ID cell shows the given value.
function rowWithRequestId(page: Page, requestId: string) {
  return page.getByRole('row').filter({ hasText: requestId });
}

test.beforeEach(async ({ page }) => {
  // Pin "today" so the date picker always opens on April 2026.
  await page.clock.setFixedTime(new Date('2026-04-15T12:00:00'));
  await stubAdminSession(page);
});

test('admin can page through audit logs and change the page size', async ({ page }) => {
  const queries = await stubAuditLogs(page);

  await loginAndOpen(page, 'Audit Logs', /\/audit-logs$/);
  await expect(rowWithRequestId(page, 'req-audit-01')).toBeVisible();
  await expect(page.getByText(/Showing 1-10 of 23 events/)).toBeVisible();

  await page.getByRole('link', { name: 'Go to next page' }).click();
  await expect(rowWithRequestId(page, 'req-audit-11')).toBeVisible();
  await expect(rowWithRequestId(page, 'req-audit-01')).toHaveCount(0);
  await expect(page.getByText(/Showing 11-20 of 23 events/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '2', limit: '10' });

  // Changing the page size goes back to page 1.
  await page.getByRole('combobox').filter({ hasText: /^10$/ }).click();
  await page.getByRole('option', { name: '50', exact: true }).click();
  await expect(page.getByText(/Showing 1-23 of 23 events/)).toBeVisible();
  await expect(rowWithRequestId(page, 'req-audit-23')).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '1', limit: '50' });
  await expect(page.getByRole('link', { name: 'Go to next page' })).toHaveClass(
    /pointer-events-none/
  );
});

test('admin can filter audit logs by date range, actor and request ID, then reset', async ({
  page,
}) => {
  const queries = await stubAuditLogs(page);

  await loginAndOpen(page, 'Audit Logs', /\/audit-logs$/);
  await expect(page.getByText(/Showing 1-10 of 23 events/)).toBeVisible();

  await page.getByRole('button', { name: 'Pick a date range' }).click();
  await page.getByRole('button', { name: /April 10th, 2026/ }).click();
  // The picker stays open after the first click and closes once the range is complete.
  await expect(page.getByRole('button', { name: 'Apr 10, 2026 - ...' })).toBeVisible();
  await page.getByRole('button', { name: /April 12th, 2026/ }).click();
  await expect(page.getByRole('grid').first()).toBeHidden();
  await expect(page.getByRole('button', { name: 'Apr 10, 2026 - Apr 12, 2026' })).toBeVisible();

  await page.getByLabel('Actor email').fill('  rbac_admin@rbac.local  ');
  await page.getByLabel('Search request ID').fill('req-audit-01');

  // Typing alone does not send a request; only Apply does.
  const requestsBeforeApply = queries.length;
  await page.getByRole('button', { name: 'Apply Filters' }).click();

  await expect(page.getByText(/Showing 1-1 of 1 events/)).toBeVisible();
  await expect(rowWithRequestId(page, 'req-audit-01')).toBeVisible();
  await expect.poll(() => queries.length).toBe(requestsBeforeApply + 1);
  await expect
    .poll(() => queries.at(-1))
    .toEqual({
      page: '1',
      limit: '10',
      dateFrom: '2026-04-10',
      dateTo: '2026-04-12',
      actorEmail: 'rbac_admin@rbac.local',
      requestId: 'req-audit-01',
    });

  await page.getByRole('button', { name: 'Reset Filters' }).click();

  await expect(page.getByText(/Showing 1-10 of 23 events/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pick a date range' })).toBeVisible();
  await expect(page.getByLabel('Actor email')).toHaveValue('');
  await expect(page.getByLabel('Search request ID')).toHaveValue('');
  await expect.poll(() => queries.at(-1)).toEqual({ page: '1', limit: '10' });
});

test('advanced filters send entity fields and close the drawer', async ({ page }) => {
  const queries = await stubAuditLogs(page);

  await loginAndOpen(page, 'Audit Logs', /\/audit-logs$/);
  await expect(page.getByText(/Showing 1-10 of 23 events/)).toBeVisible();

  await page.getByRole('button', { name: 'Advanced Filters' }).click();
  const drawer = page.getByRole('dialog', { name: 'Advanced Filters' });
  await expect(drawer).toBeVisible();

  await drawer.getByLabel('Actor user ID').fill('user-1');
  await drawer.getByLabel('Entity type').fill('user');
  await drawer.getByLabel('Entity ID').fill('entity-01');
  await drawer.getByRole('button', { name: 'Apply Filters' }).click();

  await expect(drawer).toBeHidden();
  await expect(page.getByText(/Showing 1-1 of 1 events/)).toBeVisible();
  await expect
    .poll(() => queries.at(-1))
    .toEqual({
      page: '1',
      limit: '10',
      actorUserId: 'user-1',
      entityType: 'user',
      entityId: 'entity-01',
    });
});
