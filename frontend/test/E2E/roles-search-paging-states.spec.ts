import { expect, test } from '@playwright/test';
import { apiPath, json, jsonError, loginAndOpen, stubAdminSession } from './support/stubs';

const TOTAL = 15;

const ALL_ROLES = Array.from({ length: TOTAL }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `role-${n}`,
    name: `ROLE_${n}`,
    description: i === 4 ? 'Manages billing exports' : `Role number ${n}`,
    permissionCount: 1,
  };
});

// Serves ALL_ROLES with server-side search and paging, and records every query.
function rolesResponse(params: Record<string, string>) {
  const pageNo = Number(params.page ?? '1');
  const limit = Number(params.limit ?? '10');
  const search = (params.search ?? '').toLowerCase();
  const matching = search
    ? ALL_ROLES.filter(
        (r) => r.name.toLowerCase().includes(search) || r.description.toLowerCase().includes(search)
      )
    : ALL_ROLES;
  return {
    ok: true,
    data: {
      roles: matching.slice((pageNo - 1) * limit, pageNo * limit),
      page: pageNo,
      limit,
      total: matching.length,
      totalPages: Math.max(1, Math.ceil(matching.length / limit)),
    },
    requestId: `req-roles-${pageNo}`,
  };
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
});

test('admin can page through roles, change the page size and reset it', async ({ page }) => {
  const queries: Array<Record<string, string>> = [];

  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) => {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      queries.push(params);
      return json(route, rolesResponse(params));
    }
  );

  await loginAndOpen(page, 'Roles', /\/roles$/);
  await expect(page.getByText('ROLE_01', { exact: true })).toBeVisible();
  await expect(page.getByText(/Showing 1-10 of 15 roles/)).toBeVisible();

  await page.getByRole('link', { name: 'Go to next page' }).click();
  await expect(page.getByText('ROLE_11', { exact: true })).toBeVisible();
  await expect(page.getByText('ROLE_01', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Showing 11-15 of 15 roles/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '2', limit: '10' });

  await page.getByRole('combobox').filter({ hasText: /^10$/ }).click();
  await page.getByRole('option', { name: '20', exact: true }).click();
  await expect(page.getByText(/Showing 1-15 of 15 roles/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '1', limit: '20' });

  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByText(/Showing 1-10 of 15 roles/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '1', limit: '10' });
});

test('admin can search roles by description, see an empty result, and reset the search', async ({
  page,
}) => {
  const queries: Array<Record<string, string>> = [];

  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) => {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      queries.push(params);
      return json(route, rolesResponse(params));
    }
  );

  await loginAndOpen(page, 'Roles', /\/roles$/);
  await expect(page.getByText(/Showing 1-10 of 15 roles/)).toBeVisible();
  await page.getByRole('link', { name: 'Go to next page' }).click();
  await expect(page.getByText(/Showing 11-15 of 15 roles/)).toBeVisible();

  // Typing alone does not search; Apply Filters sends the trimmed term and returns to page 1.
  const search = page.getByRole('textbox', { name: 'Search' });
  await search.fill('  billing  ');
  const before = queries.length;
  await page.getByRole('button', { name: 'Apply Filters' }).click();
  await expect(page.getByText('ROLE_05', { exact: true })).toBeVisible();
  await expect(page.getByText(/Showing 1-1 of 1 roles/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '1', search: 'billing' });
  expect(queries.slice(0, before).some((q) => 'search' in q)).toBe(false);

  await search.fill('no-such-role');
  await page.getByRole('button', { name: 'Apply Filters' }).click();
  await expect(page.getByText('No roles found.')).toBeVisible();
  await expect(page.getByText(/Showing 0-0 of 0 roles/)).toBeVisible();

  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByText('ROLE_01', { exact: true })).toBeVisible();
  await expect(page.getByText(/Showing 1-10 of 15 roles/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).not.toHaveProperty('search');
});

test('roles page shows a load error and recovers on retry', async ({ page }) => {
  let fail = true;

  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) => {
      if (fail) return jsonError(route, 500, 'INTERNAL_ERROR', 'Roles service unavailable');
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      return json(route, rolesResponse(params));
    }
  );

  await loginAndOpen(page, 'Roles', /\/roles$/);
  await expect(page.getByText('Roles service unavailable')).toBeVisible();
  await expect(page.getByText('No roles found.')).toBeVisible();

  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();

  await expect(page.getByText('ROLE_01', { exact: true })).toBeVisible();
  await expect(page.getByText('Roles service unavailable')).toHaveCount(0);
});
