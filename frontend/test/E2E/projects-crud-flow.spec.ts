import { expect, test, type Page } from '@playwright/test';
import {
  ADMIN_PERMISSIONS,
  apiPath,
  json,
  jsonError,
  loginAndOpen,
  openRowAction,
  stubAdminSession,
} from './support/stubs';

type ProjectRow = {
  id: string;
  name: string;
  ownerId: string | null;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
};

const USERS = [
  { id: 'user-1', email: 'rbac_admin@rbac.local', name: 'Admin', status: 'ACTIVE' },
  { id: 'user-2', email: 'rbac_editor@rbac.local', name: 'Editor', status: 'ACTIVE' },
];

function project(id: string, name: string, extra: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id,
    name,
    ownerId: 'user-1',
    isArchived: false,
    createdAt: '2026-04-09T10:00:00.000Z',
    updatedAt: '2026-04-11T10:00:00.000Z',
    ...extra,
  };
}

// An in-memory projects API that behaves like the backend: active names are unique
// (ignoring case), archived projects are hidden unless includeArchived=true, and
// archived projects cannot be edited.
async function stubProjectsApi(page: Page) {
  const rows: ProjectRow[] = [
    project('project-1', 'Platform Core'),
    project('project-2', 'Legacy API', { isArchived: true }),
  ];
  const listQueries: Array<Record<string, string>> = [];
  const writes: Array<{ method: string; path: string; body: unknown }> = [];

  const nameTaken = (name: string, exceptId?: string) =>
    rows.some(
      (r) => !r.isArchived && r.id !== exceptId && r.name.toLowerCase() === name.toLowerCase()
    );

  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) =>
      json(route, {
        ok: true,
        data: { items: USERS, meta: { page: 1, limit: 100, total: 2, hasNext: false } },
        requestId: 'req-users',
      })
  );

  await page.route(
    apiPath((p) => p === '/api/projects'),
    (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        const body = req.postDataJSON() as { name: string; ownerId?: string };
        writes.push({ method: 'POST', path: '/api/projects', body });
        if (nameTaken(body.name)) {
          return jsonError(route, 409, 'CONFLICT', 'Project name already exists');
        }
        const created = project(`project-${rows.length + 1}`, body.name, {
          ownerId: body.ownerId ?? null,
        });
        rows.unshift(created);
        return json(route, { ok: true, data: { project: created }, requestId: 'req-create' }, 201);
      }

      const params = Object.fromEntries(new URL(req.url()).searchParams);
      listQueries.push(params);
      let items = rows.filter((r) => params.includeArchived === 'true' || !r.isArchived);
      if (params.search) {
        items = items.filter((r) => r.name.toLowerCase().includes(params.search.toLowerCase()));
      }
      if (params.ownerId) items = items.filter((r) => r.ownerId === params.ownerId);
      return json(route, {
        ok: true,
        data: { items, meta: { page: 1, limit: 10, total: items.length, hasNext: false } },
        requestId: 'req-projects',
      });
    }
  );

  await page.route(
    apiPath((p) => /^\/api\/projects\/[^/]+$/.test(p)),
    (route) => {
      const req = route.request();
      const id = new URL(req.url()).pathname.split('/').pop()!;
      const row = rows.find((r) => r.id === id && !r.isArchived);
      if (!row) return jsonError(route, 404, 'NOT_FOUND', 'Project not found');

      if (req.method() === 'PATCH') {
        const body = req.postDataJSON() as { name?: string; ownerId?: string | null };
        writes.push({ method: 'PATCH', path: `/api/projects/${id}`, body });
        if (body.name && nameTaken(body.name, id)) {
          return jsonError(route, 409, 'CONFLICT', 'Project name already exists');
        }
        Object.assign(row, body);
        return json(route, { ok: true, data: { project: row }, requestId: 'req-update' });
      }

      // DELETE archives.
      writes.push({ method: 'DELETE', path: `/api/projects/${id}`, body: null });
      row.isArchived = true;
      return json(route, { ok: true, data: { success: true }, requestId: 'req-archive' });
    }
  );

  return { listQueries, writes };
}

test.describe('projects as an admin', () => {
  test.beforeEach(async ({ page }) => {
    await stubAdminSession(page, [...ADMIN_PERMISSIONS, 'projects.write', 'projects.edit']);
  });

  test('admin creates a project with an owner and sees a duplicate name refused', async ({
    page,
  }) => {
    const { writes } = await stubProjectsApi(page);
    await loginAndOpen(page, 'Projects', /\/projects$/);
    await expect(page.getByText('Platform Core', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Create Project' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create project' });

    // A taken name (case-insensitive) is refused inside the dialog, which stays open.
    await dialog.getByLabel('Name').fill('platform core');
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog.getByText('A project with this name already exists.')).toBeVisible();

    await dialog.getByLabel('Name').fill('  Billing   Service ');
    await dialog.getByRole('combobox', { name: 'Owner' }).click();
    await page.getByRole('option', { name: 'rbac_editor@rbac.local' }).click();
    await dialog.getByRole('button', { name: 'Create' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText('Project created.')).toBeVisible();
    const row = page.getByRole('row', { name: /Billing Service/ });
    await expect(row.getByText('rbac_editor@rbac.local')).toBeVisible();
    expect(writes.at(-1)).toEqual({
      method: 'POST',
      path: '/api/projects',
      body: { name: 'Billing Service', ownerId: 'user-2' },
    });
  });

  test('admin renames a project, sending only the changed field', async ({ page }) => {
    const { writes } = await stubProjectsApi(page);
    await loginAndOpen(page, 'Projects', /\/projects$/);

    await openRowAction(page, /Platform Core/, 'Edit');
    const dialog = page.getByRole('dialog', { name: 'Edit project' });
    await expect(dialog.getByLabel('Name')).toHaveValue('Platform Core');
    await dialog.getByLabel('Name').fill('Platform Core v2');
    await dialog.getByRole('button', { name: 'Save' }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText('Platform Core v2', { exact: true })).toBeVisible();
    expect(writes.at(-1)).toEqual({
      method: 'PATCH',
      path: '/api/projects/project-1',
      body: { name: 'Platform Core v2' },
    });
  });

  test('admin archives a project; it leaves the list and reappears with archived included', async ({
    page,
  }) => {
    const { writes, listQueries } = await stubProjectsApi(page);
    await loginAndOpen(page, 'Projects', /\/projects$/);

    // Archived projects are hidden by default and have no actions.
    await expect(page.getByText('Legacy API', { exact: true })).toHaveCount(0);

    await openRowAction(page, /Platform Core/, 'Archive');
    const confirm = page.getByRole('alertdialog', { name: 'Archive project?' });
    await expect(confirm).toContainText('Platform Core');
    await confirm.getByRole('button', { name: 'Archive' }).click();

    await expect(confirm).toBeHidden();
    await expect(page.getByText('Project archived.')).toBeVisible();
    await expect(page.getByText('No projects found.')).toBeVisible();
    expect(writes.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/projects/project-1' });

    await page.getByRole('combobox', { name: 'Archived projects' }).click();
    await page.getByRole('option', { name: 'Include archived' }).click();
    await page.getByRole('button', { name: 'Apply Filters' }).click();

    await expect(page.getByText('Platform Core', { exact: true })).toBeVisible();
    await expect(page.getByText('Legacy API', { exact: true })).toBeVisible();
    expect(listQueries.at(-1)).toMatchObject({ includeArchived: 'true' });
    await expect(
      page.getByRole('row', { name: /Legacy API/ }).getByRole('button', { name: /Action/i })
    ).toHaveCount(0);
  });

  test('admin clears a project owner, which sends ownerId null', async ({ page }) => {
    const { writes } = await stubProjectsApi(page);
    await loginAndOpen(page, 'Projects', /\/projects$/);

    await openRowAction(page, /Platform Core/, 'Edit');
    const dialog = page.getByRole('dialog', { name: 'Edit project' });
    await dialog.getByRole('combobox', { name: 'Owner' }).click();
    await page.getByRole('option', { name: 'No owner' }).click();
    await dialog.getByRole('button', { name: 'Save' }).click();

    await expect(dialog).toBeHidden();
    expect(writes.at(-1)).toEqual({
      method: 'PATCH',
      path: '/api/projects/project-1',
      body: { ownerId: null },
    });
    await expect(
      page
        .getByRole('row', { name: /Platform Core/ })
        .getByRole('cell')
        .nth(1)
    ).toHaveText('-');
  });

  test('renaming onto a taken name is refused inside the dialog', async ({ page }) => {
    const { writes } = await stubProjectsApi(page);
    await loginAndOpen(page, 'Projects', /\/projects$/);

    // A second active project to collide with.
    await page.getByRole('button', { name: 'Create Project' }).click();
    const create = page.getByRole('dialog', { name: 'Create project' });
    await create.getByLabel('Name').fill('Billing');
    await create.getByRole('button', { name: 'Create' }).click();
    await expect(create).toBeHidden();

    await openRowAction(page, /Platform Core/, 'Edit');
    const dialog = page.getByRole('dialog', { name: 'Edit project' });
    await dialog.getByLabel('Name').fill('BILLING');
    await dialog.getByRole('button', { name: 'Save' }).click();

    await expect(dialog.getByText('A project with this name already exists.')).toBeVisible();
    await expect(dialog.getByLabel('Name')).toHaveValue('BILLING');
    expect(writes.at(-1)).toMatchObject({ method: 'PATCH', body: { name: 'BILLING' } });
    await page.keyboard.press('Escape');
    await expect(page.getByText('Platform Core', { exact: true })).toBeVisible();
  });

  test('a failed archive shows the error and keeps the project listed', async ({ page }) => {
    await stubProjectsApi(page);
    await page.route(
      apiPath((p) => p === '/api/projects/project-1'),
      (route) => jsonError(route, 500, 'INTERNAL', 'Archive service unavailable')
    );
    await loginAndOpen(page, 'Projects', /\/projects$/);

    await openRowAction(page, /Platform Core/, 'Archive');
    const confirm = page.getByRole('alertdialog', { name: 'Archive project?' });
    await confirm.getByRole('button', { name: 'Archive' }).click();

    await expect(confirm).toBeHidden();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Archive service unavailable' })
    ).toBeVisible();
    await expect(page.getByText('Platform Core', { exact: true })).toBeVisible();
    await expect(page.getByText('Project archived.')).toHaveCount(0);
  });

  test('search and owner filters are sent on Apply and cleared on Reset', async ({ page }) => {
    const { listQueries } = await stubProjectsApi(page);
    await loginAndOpen(page, 'Projects', /\/projects$/);
    await expect(page.getByText('Platform Core', { exact: true })).toBeVisible();

    await page.getByLabel('Search').fill('  core ');
    await page.getByRole('combobox', { name: 'Owner' }).click();
    await page.getByRole('option', { name: 'rbac_admin@rbac.local' }).click();
    await page.getByRole('button', { name: 'Apply Filters' }).click();

    await expect
      .poll(() => listQueries.at(-1))
      .toEqual({ page: '1', limit: '10', search: 'core', ownerId: 'user-1' });

    await page.getByRole('button', { name: 'Reset Filters' }).click();
    await expect.poll(() => listQueries.at(-1)).toEqual({ page: '1', limit: '10' });
    await expect(page.getByLabel('Search')).toHaveValue('');
  });
});

test('an editor can rename projects but not create or archive them', async ({ page }) => {
  await stubAdminSession(page, [
    'users.read',
    'users.edit',
    'projects.read',
    'projects.edit',
    'audit.read',
    'roles.read',
    'permissions.read',
  ]);
  await stubProjectsApi(page);
  await loginAndOpen(page, 'Projects', /\/projects$/);

  await expect(page.getByRole('button', { name: 'Create Project' })).toBeDisabled();
  await page
    .getByRole('row', { name: /Platform Core/ })
    .getByRole('button', { name: /Action/i })
    .click();
  await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Archive' })).toHaveCount(0);
});

test('a viewer sees projects with owners but no write controls', async ({ page }) => {
  await stubAdminSession(page, [
    'users.read',
    'projects.read',
    'audit.read',
    'roles.read',
    'permissions.read',
  ]);
  await stubProjectsApi(page);
  await loginAndOpen(page, 'Projects', /\/projects$/);

  await expect(
    page.getByRole('row', { name: /Platform Core/ }).getByText('rbac_admin@rbac.local')
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create Project' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /Action/i })).toHaveCount(0);
});
