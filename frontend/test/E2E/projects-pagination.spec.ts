import { expect, test } from '@playwright/test';
import { apiPath, json, jsonError, loginAndOpen, stubAdminSession } from './support/stubs';

const TOTAL = 15;

const ALL_PROJECTS = Array.from({ length: TOTAL }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return {
    id: `project-${n}`,
    name: `Project ${n}`,
    ownerId: 'user-1',
    isArchived: false,
    createdAt: '2026-04-09T10:00:00.000Z',
    updatedAt: '2026-04-11T10:00:00.000Z',
  };
});

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
});

test('admin can page through projects, change the page size and reset it', async ({ page }) => {
  const queries: Array<Record<string, string>> = [];

  await page.route(
    apiPath((p) => p === '/api/projects'),
    (route) => {
      const params = Object.fromEntries(new URL(route.request().url()).searchParams);
      queries.push(params);
      const pageNo = Number(params.page ?? '1');
      const limit = Number(params.limit ?? '10');
      const items = ALL_PROJECTS.slice((pageNo - 1) * limit, pageNo * limit);
      return json(route, {
        ok: true,
        data: {
          items,
          meta: { page: pageNo, limit, total: TOTAL, hasNext: pageNo * limit < TOTAL },
        },
        requestId: `req-projects-${pageNo}`,
      });
    }
  );

  await loginAndOpen(page, 'Projects', /\/projects$/);
  await expect(page.getByText('Project 01', { exact: true })).toBeVisible();
  await expect(page.getByText(/Showing 1-10 of 15 projects/)).toBeVisible();

  await page.getByRole('link', { name: 'Go to next page' }).click();
  await expect(page.getByText('Project 11', { exact: true })).toBeVisible();
  await expect(page.getByText('Project 01', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Showing 11-15 of 15 projects/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '2', limit: '10' });

  await page.getByRole('combobox').filter({ hasText: /^10$/ }).click();
  await page.getByRole('option', { name: '20', exact: true }).click();
  await expect(page.getByText(/Showing 1-15 of 15 projects/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '1', limit: '20' });

  await page.getByRole('button', { name: 'Reset Filters' }).click();
  await expect(page.getByText(/Showing 1-10 of 15 projects/)).toBeVisible();
  await expect.poll(() => queries.at(-1)).toMatchObject({ page: '1', limit: '10' });
});

test('projects page shows the API error and recovers on Apply Filters', async ({ page }) => {
  let fail = true;

  await page.route(
    apiPath((p) => p === '/api/projects'),
    (route) => {
      if (fail) return jsonError(route, 500, 'INTERNAL_ERROR', 'Projects service unavailable');
      return json(route, {
        ok: true,
        data: {
          items: ALL_PROJECTS.slice(0, 2),
          meta: { page: 1, limit: 10, total: 2, hasNext: false },
        },
        requestId: 'req-projects',
      });
    }
  );

  await loginAndOpen(page, 'Projects', /\/projects$/);
  await expect(
    page.getByRole('alert').filter({ hasText: 'Projects service unavailable' })
  ).toBeVisible();
  await expect(page.getByText('No projects found.')).toBeVisible();

  fail = false;
  await page.getByRole('button', { name: 'Apply Filters' }).click();

  await expect(page.getByText('Project 01', { exact: true })).toBeVisible();
  await expect(page.getByText('Projects service unavailable')).toHaveCount(0);
});
