import { expect, test } from '@playwright/test';
import { apiPath, json, loginAndOpen, stubAdminSession } from './support/stubs';

const TOTAL = 25;

const ALL_USERS = Array.from({ length: TOTAL }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `user-${n}`,
    name: `Person ${n}`,
    email: `person_${n}@rbac.local`,
    status: 'ACTIVE',
    roles: [{ id: 'role-viewer', name: 'VIEWER' }],
    createdAt: '2026-04-10T10:00:00.000Z',
    updatedAt: '2026-04-11T10:00:00.000Z',
  };
});

test('admin can page through users and the page number reaches the API', async ({ page }) => {
  const requestedPages: number[] = [];

  await stubAdminSession(page);
  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) => {
      const params = new URL(route.request().url()).searchParams;
      const pageNo = Number(params.get('page') ?? '1');
      const limit = Number(params.get('limit') ?? '10');
      requestedPages.push(pageNo);

      const items = ALL_USERS.slice((pageNo - 1) * limit, pageNo * limit);
      return json(route, {
        ok: true,
        data: {
          items,
          meta: { page: pageNo, limit, total: TOTAL, hasNext: pageNo * limit < TOTAL },
        },
        requestId: `req-users-page-${pageNo}`,
      });
    }
  );

  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByText('Person 01', { exact: true })).toBeVisible();
  await expect(page.getByText(/Showing 1-10 of 25/)).toBeVisible();

  await page.getByRole('link', { name: 'Go to next page' }).click();
  await expect(page.getByText('Person 11', { exact: true })).toBeVisible();
  await expect(page.getByText('Person 01', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Showing 11-20 of 25/)).toBeVisible();

  // Jump straight to the last page by its number.
  await page.getByRole('link', { name: '3', exact: true }).click();
  await expect(page.getByText('Person 25', { exact: true })).toBeVisible();
  await expect(page.getByText(/Showing 21-25 of 25/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to next page' })).toHaveClass(
    /pointer-events-none/
  );

  await page.getByRole('link', { name: 'Go to previous page' }).click();
  await expect(page.getByText('Person 11', { exact: true })).toBeVisible();

  expect(requestedPages).toEqual(expect.arrayContaining([1, 2, 3]));
  await expect.poll(() => requestedPages.at(-1)).toBe(2);
});
