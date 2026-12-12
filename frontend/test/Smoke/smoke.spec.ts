import { expect, test, type Page } from '@playwright/test';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  ADMIN_STORAGE_STATE,
  EDITOR_EMAIL,
  EDITOR_PASSWORD,
  VIEWER_EMAIL,
  VIEWER_PASSWORD,
} from './credentials';

// Runs against the real backend and the seeded database. Keep the number of
// sign-ins low: the backend allows 10 login attempts per IP and email every 10
// minutes. The admin CRUD tests reuse the session global setup stored; only the
// tests that need their own session sign in through the UI.

async function signIn(page: Page, email = ADMIN_EMAIL, password = ADMIN_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);
}

// Opens the dashboard with the admin session from global setup.
async function openAsAdmin(page: Page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/$/);
}

async function applySearch(page: Page, text: string) {
  await page.getByLabel('Search').fill(text);
  await page.getByRole('button', { name: 'Apply Filters' }).click();
}

test.describe('signed-in admin', () => {
  test.use({ storageState: ADMIN_STORAGE_STATE });

  test('core pages load seeded data from the real API', async ({ page }) => {
    await openAsAdmin(page);

    // The seed creates at least the admin, editor and viewer accounts.
    const usersKpi = page.getByText('Total Users', { exact: true }).locator('..');
    await expect(usersKpi).toContainText(/\d+/);

    await page.getByRole('link', { name: 'Users' }).click();
    await expect(page).toHaveURL(/\/users$/);
    await applySearch(page, ADMIN_EMAIL);
    await expect(page.getByRole('row', { name: new RegExp(ADMIN_EMAIL) })).toBeVisible();

    await page.getByRole('link', { name: 'Roles' }).click();
    await expect(page).toHaveURL(/\/roles$/);
    for (const role of ['ADMIN', 'EDITOR', 'VIEWER']) {
      await expect(page.getByRole('cell', { name: role, exact: true })).toBeVisible();
    }

    await page.getByRole('link', { name: 'Projects' }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByRole('cell', { name: 'Platform Core', exact: true })).toBeVisible();
    // The backend hides archived projects unless includeArchived is sent.
    await expect(page.getByRole('cell', { name: 'Legacy API', exact: true })).toHaveCount(0);

    // The page's "Include archived" filter brings it back.
    await page.getByRole('combobox', { name: 'Archived projects' }).click();
    await page.getByRole('option', { name: 'Include archived' }).click();
    await page.getByRole('button', { name: 'Apply Filters' }).click();
    await expect(page.getByRole('cell', { name: 'Legacy API', exact: true })).toBeVisible();

    // Query values arrive as strings: "false" must not count as true.
    const headers = await adminHeaders(page);
    const archivedNames = async (includeArchived?: string) =>
      (await listProjects(page, headers, includeArchived ? { includeArchived } : {})).items
        .filter((p) => p.isArchived)
        .map((p) => p.name);
    expect(await archivedNames()).toEqual([]);
    expect(await archivedNames('true')).toContain('Legacy API');
    expect(await archivedNames('false')).toEqual([]);

    await page.getByRole('link', { name: 'Audit Logs' }).click();
    await expect(page).toHaveURL(/\/audit-logs$/);
    // The global setup sign-in was written to the audit log by the backend.
    await expect(page.getByRole('row', { name: /LOGIN_SUCCESS/ }).first()).toBeVisible();
  });

  test('admin creates, edits and permanently deletes a user through the real API', async ({
    page,
  }) => {
    const email = `smoke_${Date.now()}@rbac.local`;
    const name = `Smoke ${Date.now()}`;
    const editedName = `${name} Edited`;

    await openAsAdmin(page);
    await page.getByRole('link', { name: 'Users' }).click();
    await expect(page).toHaveURL(/\/users$/);

    try {
      await page.getByRole('button', { name: 'Create User' }).click();
      const createDialog = page.getByRole('dialog', { name: 'Create user' });
      await createDialog.locator('input[type="text"]').fill(name);
      await createDialog.locator('input[type="email"]').fill(email);
      await createDialog.locator('input[type="password"]').fill('smoke@1234');
      await createDialog.getByRole('combobox').nth(1).click();
      await page.getByRole('option', { name: 'VIEWER', exact: true }).click();
      // Keep the new user's id: the audit trail check below filters on it.
      const created = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/api/users' && res.request().method() === 'POST'
      );
      await createDialog.getByRole('button', { name: 'Create' }).click();
      const createdRes = await created;
      expect(createdRes.status()).toBe(201);
      const userId = ((await createdRes.json()) as { data: { user: { id: string } } }).data.user.id;

      await expect(createDialog).not.toBeVisible();
      await expect(page.getByText('User created.', { exact: true })).toBeVisible();

      // Reload so the row comes from the database, not from client state.
      await page.reload();
      await applySearch(page, email);
      const row = page.getByRole('row', { name: new RegExp(name) });
      await expect(row).toContainText(email);
      await expect(row).toContainText('VIEWER');

      // Edit the user: the PATCH must be stored, not just reflected in client state.
      await row.getByRole('button', { name: /Action/i }).click();
      await page.getByRole('menuitem', { name: 'Edit' }).click();
      const editDialog = page.getByRole('dialog', { name: 'Edit user' });
      await editDialog.getByLabel('Name').fill(editedName);
      await editDialog.getByLabel('Status').click();
      await page.getByRole('option', { name: 'INACTIVE', exact: true }).click();
      await editDialog.getByRole('button', { name: 'Save' }).click();
      await expect(editDialog).not.toBeVisible();
      await expect(page.getByText('User updated.', { exact: true })).toBeVisible();

      await page.reload();
      await applySearch(page, email);
      const editedRow = page.getByRole('row', { name: new RegExp(editedName) });
      await expect(editedRow).toContainText(email);
      await expect(editedRow).toContainText('INACTIVE');

      // POST /api/roles/assign has no UI yet. It adds a role next to the user's
      // existing ones (the user edit form replaces them instead) and is idempotent.
      const headers = await adminHeaders(page);
      const roleIds = await listRoleIds(page, headers);
      const userRoles = async () => {
        const res = await page.request.get('/api/users', { headers, params: { search: email } });
        expect(res.status()).toBe(200);
        const body = (await res.json()) as {
          data: { items: Array<{ email: string; roles: Array<{ name: string }> }> };
        };
        return body.data.items.find((u) => u.email === email)?.roles.map((r) => r.name);
      };
      expect(await userRoles()).toEqual(['VIEWER']);
      for (let i = 0; i < 2; i++) {
        const assign = await page.request.post('/api/roles/assign', {
          headers,
          data: { userId, roleId: roleIds.EDITOR },
        });
        expect(assign.status()).toBe(200);
      }
      expect(await userRoles()).toEqual(['EDITOR', 'VIEWER']);
      const unknownRole = await page.request.post('/api/roles/assign', {
        headers,
        data: { userId, roleId: '00000000-0000-4000-8000-000000000000' },
      });
      expect(unknownRole.status()).toBe(404);
      expect(await userRoles()).toEqual(['EDITOR', 'VIEWER']);
      const assigned = await listAuditLogs(page, headers, {
        action: 'ROLE_ASSIGNED',
        entityId: userId,
      });
      expect(assigned.meta.total).toBeGreaterThanOrEqual(1);
      expect(assigned.items[0].actor?.email).toBe(ADMIN_EMAIL);

      await editedRow.getByRole('button', { name: /Action/i }).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      const deleteDialog = page.getByRole('alertdialog', { name: 'Delete user permanently?' });
      await deleteDialog.getByPlaceholder(email).fill(email);
      await deleteDialog.getByRole('button', { name: 'Delete permanently' }).click();
      await expect(page.getByText('User deleted permanently.', { exact: true })).toBeVisible();

      await page.reload();
      await applySearch(page, email);
      await expect(page.getByRole('row', { name: new RegExp(email) })).toHaveCount(0);

      // The backend wrote each of the three writes to the audit log, with the admin as actor.
      await page.getByRole('link', { name: 'Audit Logs' }).click();
      await expect(page).toHaveURL(/\/audit-logs$/);
      await page.getByRole('button', { name: 'Advanced Filters' }).click();
      const advanced = page.getByRole('dialog', { name: 'Advanced Filters' });
      await advanced.getByLabel('Entity ID').fill(userId);
      await advanced.getByRole('button', { name: 'Apply Filters' }).click();
      await expect(advanced).toBeHidden();
      for (const action of ['USER_CREATED', 'USER_UPDATED', 'USER_DELETED']) {
        const auditRow = page
          .getByRole('row')
          .filter({ has: page.getByRole('cell', { name: action, exact: true }) });
        await expect(auditRow).toHaveCount(1);
        await expect(auditRow).toContainText(userId);
        await expect(auditRow).toContainText(ADMIN_EMAIL);
      }
    } finally {
      await removeUserIfLeft(page, email);
    }
  });

  test('admin creates and edits a role, grants it a permission and deletes it through the real API', async ({
    page,
  }) => {
    // The backend stores role names in upper case.
    const roleName = `SMOKE_ROLE_${Date.now()}`;
    const permission = 'audit.read';

    await openAsAdmin(page);
    await page.getByRole('link', { name: 'Roles' }).click();
    await expect(page).toHaveURL(/\/roles$/);

    try {
      await page.getByRole('button', { name: 'Create Role' }).click();
      const createDialog = page.getByRole('dialog', { name: 'Create role' });
      await createDialog.getByPlaceholder('e.g. ADMIN').fill(roleName);
      await createDialog.getByPlaceholder('Optional').fill('Created by the smoke suite');
      // Keep the new role's id: the audit trail check below filters on it.
      const created = page.waitForResponse(
        (res) => new URL(res.url()).pathname === '/api/roles' && res.request().method() === 'POST'
      );
      await createDialog.getByRole('button', { name: 'Create' }).click();
      const createdRes = await created;
      expect(createdRes.status()).toBe(201);
      const roleId = ((await createdRes.json()) as { data: { role: { id: string } } }).data.role.id;
      await expect(createDialog).not.toBeVisible();
      await expect(page.getByText('Role created.', { exact: true })).toBeVisible();

      // Reload so the row comes from the database, not from client state.
      await page.reload();
      await applySearch(page, roleName);
      const row = page.getByRole('row', { name: new RegExp(roleName) });
      await expect(row).toContainText('Created by the smoke suite');

      // Edit the description: the PATCH must be stored, not just reflected in client state.
      await row.getByRole('button', { name: /Action/i }).click();
      await page.getByRole('menuitem', { name: 'Edit' }).click();
      const editDialog = page.getByRole('dialog', { name: 'Edit role' });
      await editDialog.getByPlaceholder('Optional').fill('Edited by the smoke suite');
      await editDialog.getByRole('button', { name: 'Save' }).click();
      await expect(editDialog).not.toBeVisible();
      await expect(page.getByText('Role updated.', { exact: true })).toBeVisible();

      await page.reload();
      await applySearch(page, roleName);
      await expect(page.getByRole('row', { name: new RegExp(roleName) })).toContainText(
        'Edited by the smoke suite'
      );

      // Grant one permission through the real permission catalog.
      await row.getByRole('button', { name: /Action/i }).click();
      await page.getByRole('menuitem', { name: /Assign Permissions/i }).click();
      await page.getByRole('button', { name: 'Continue' }).click();
      const heading = page.getByRole('heading', { name: `Assign permissions: ${roleName}` });
      await expect(heading).toBeVisible();
      await expect(page.getByText('Selected: 0').first()).toBeVisible();
      await page
        .locator('label')
        .filter({ hasText: permission })
        .locator('input[type="checkbox"]')
        .check();
      await expect(page.getByText('Selected: 1').first()).toBeVisible();
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(heading).not.toBeVisible();

      // The grant was stored: after a reload the role details list it.
      await page.reload();
      await applySearch(page, roleName);
      await page
        .getByRole('row', { name: new RegExp(roleName) })
        .getByRole('button', { name: /Action/i })
        .click();
      await page.getByRole('menuitem', { name: 'View' }).click();
      const sheet = page.getByRole('dialog', { name: 'Role details' });
      await expect(sheet.getByText(permission, { exact: true })).toBeVisible();
      await sheet.getByRole('button', { name: 'Close' }).click();
      await expect(sheet).toBeHidden();

      await page
        .getByRole('row', { name: new RegExp(roleName) })
        .getByRole('button', { name: /Action/i })
        .click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      const deleteDialog = page.getByRole('alertdialog', { name: 'Delete role permanently?' });
      await deleteDialog.getByPlaceholder(roleName).fill(roleName);
      await deleteDialog.getByRole('button', { name: 'Delete permanently' }).click();
      await expect(page.getByText('Role deleted permanently.', { exact: true })).toBeVisible();

      await page.reload();
      await applySearch(page, roleName);
      await expect(page.getByRole('row', { name: new RegExp(roleName) })).toHaveCount(0);

      // The backend wrote each of the four role writes to the audit log, with the admin
      // as actor. These requests also check that the backend itself applies the audit
      // log filters and paging: the mocked E2E tests only cover the filter UI.
      const headers = await adminHeaders(page);
      const forRole = { entityType: 'ROLE', entityId: roleId };
      const all = await listAuditLogs(page, headers, { ...forRole, limit: 100 });
      expect(all.items.map((item) => item.action).sort()).toEqual([
        'ROLE_CREATED',
        'ROLE_DELETED',
        'ROLE_PERMISSION_UPDATED',
        'ROLE_UPDATED',
      ]);
      for (const item of all.items) {
        expect(item.entityId).toBe(roleId);
        expect(item.actor?.email).toBe(ADMIN_EMAIL);
      }

      const onlyUpdated = await listAuditLogs(page, headers, {
        ...forRole,
        action: 'ROLE_UPDATED',
      });
      expect(onlyUpdated.items.map((item) => item.action)).toEqual(['ROLE_UPDATED']);

      const firstPage = await listAuditLogs(page, headers, { ...forRole, limit: 3, page: 1 });
      const secondPage = await listAuditLogs(page, headers, { ...forRole, limit: 3, page: 2 });
      expect(firstPage.meta).toMatchObject({ page: 1, limit: 3, total: 4, hasNext: true });
      expect(secondPage.meta).toMatchObject({ page: 2, limit: 3, total: 4, hasNext: false });
      expect(firstPage.items).toHaveLength(3);
      expect(secondPage.items).toHaveLength(1);
      // The two pages split the same four rows, newest first, with none repeated.
      expect([...firstPage.items, ...secondPage.items].map((item) => item.id)).toEqual(
        all.items.map((item) => item.id)
      );
    } finally {
      await removeRoleIfLeft(page, roleName);
    }
  });

  // Drives the Projects page against the real API and checks the stored result through
  // the API. The backend only archives projects, it never deletes them, so every run
  // leaves one archived "Smoke Project" row behind.
  test('admin creates, renames and archives a project through the UI', async ({ page }) => {
    const name = `Smoke Project ${Date.now()}`;
    const renamed = `${name} Renamed`;

    await openAsAdmin(page);
    const headers = await adminHeaders(page);
    let projectId: string | undefined;
    const findProject = async (projectName: string) =>
      (
        await listProjects(page, headers, { includeArchived: 'true', search: projectName })
      ).items.find((p) => p.name === projectName);

    try {
      await page.getByRole('link', { name: 'Projects' }).click();
      await expect(page).toHaveURL(/\/projects$/);

      // Create with an owner. The backend collapses the extra spaces.
      await page.getByRole('button', { name: 'Create Project' }).click();
      const create = page.getByRole('dialog', { name: 'Create project' });
      await create.getByLabel('Name').fill(`  ${name.replace(/ /g, '   ')} `);
      await create.getByRole('combobox', { name: 'Owner' }).click();
      await page.getByRole('option', { name: EDITOR_EMAIL, exact: true }).click();
      await create.getByRole('button', { name: 'Create' }).click();
      await expect(create).toBeHidden();

      const row = page.getByRole('row', { name: new RegExp(name) });
      await expect(row.getByRole('cell', { name, exact: true })).toBeVisible();
      await expect(row.getByText(EDITOR_EMAIL)).toBeVisible();
      const created = await findProject(name);
      expect(created).toMatchObject({ name, isArchived: false });
      projectId = created!.id;

      // Active names are unique, case-insensitively: the dialog says so and stays open.
      await page.getByRole('button', { name: 'Create Project' }).click();
      const duplicate = page.getByRole('dialog', { name: 'Create project' });
      await duplicate.getByLabel('Name').fill(name.toUpperCase());
      await duplicate.getByRole('button', { name: 'Create' }).click();
      await expect(duplicate.getByText('A project with this name already exists.')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(duplicate).toBeHidden();

      // Rename.
      await row.getByRole('button', { name: /Action/i }).click();
      await page.getByRole('menuitem', { name: 'Edit' }).click();
      const edit = page.getByRole('dialog', { name: 'Edit project' });
      await expect(edit.getByLabel('Name')).toHaveValue(name);
      await edit.getByLabel('Name').fill(renamed);
      await edit.getByRole('button', { name: 'Save' }).click();
      await expect(edit).toBeHidden();
      await expect(page.getByRole('cell', { name: renamed, exact: true })).toBeVisible();
      expect((await findProject(renamed))?.id).toBe(projectId);

      // Archive: it leaves the default list and stays readable with archived included.
      await page
        .getByRole('row', { name: new RegExp(renamed) })
        .getByRole('button', { name: /Action/i })
        .click();
      await page.getByRole('menuitem', { name: 'Archive' }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Archive project?' });
      await confirm.getByRole('button', { name: 'Archive' }).click();
      await expect(confirm).toBeHidden();
      await expect(page.getByText('Project archived.')).toBeVisible();
      await expect(page.getByRole('cell', { name: renamed, exact: true })).toHaveCount(0);
      expect(await findProject(renamed)).toMatchObject({ id: projectId, isArchived: true });

      // An archived project can no longer change.
      const renameArchived = await page.request.patch(`/api/projects/${projectId}`, {
        headers,
        data: { name: `${renamed} Again` },
      });
      expect(renameArchived.status()).toBe(404);
      const archiveAgain = await page.request.delete(`/api/projects/${projectId}`, { headers });
      expect(archiveAgain.status()).toBe(404);

      // The backend wrote each UI action to the audit log, with the admin as actor.
      const audit = await listAuditLogs(page, headers, {
        entityType: 'PROJECT',
        entityId: projectId,
        limit: 100,
      });
      expect(audit.items.map((item) => item.action).sort()).toEqual([
        'PROJECT_ARCHIVED',
        'PROJECT_CREATED',
        'PROJECT_UPDATED',
      ]);
      for (const item of audit.items) expect(item.actor?.email).toBe(ADMIN_EMAIL);
    } finally {
      // Archive the project if the test stopped before doing so (a 404 means it already is).
      if (projectId) await page.request.delete(`/api/projects/${projectId}`, { headers });
    }
  });

  test('the audit summary agrees with the real list totals and fills the stat cards', async ({
    page,
  }) => {
    await openAsAdmin(page);
    const headers = await adminHeaders(page);
    const summary = async (params: Record<string, string> = {}) => {
      const res = await page.request.get('/api/audit-logs/summary', { headers, params });
      expect(res.status()).toBe(200);
      return ((await res.json()) as { data: { total: number; last24h: number; failures: number } })
        .data;
    };

    const all = await summary();
    expect(all.total).toBe((await listAuditLogs(page, headers, { limit: 1 })).meta.total);
    // Global setup signed in moments ago, so the last 24 hours are never empty.
    expect(all.last24h).toBeGreaterThan(0);
    expect(all.last24h).toBeLessThanOrEqual(all.total);
    expect(all.failures).toBeLessThanOrEqual(all.total);

    // Within one action, every count follows the filter.
    const failures = await summary({ action: 'LOGIN_FAILURE' });
    const failureList = await listAuditLogs(page, headers, { action: 'LOGIN_FAILURE', limit: 1 });
    expect(failures.total).toBe(failureList.meta.total);
    expect(failures.failures).toBe(failures.total);
    const successes = await summary({ action: 'LOGIN_SUCCESS' });
    expect(successes.failures).toBe(0);

    // The page shows the same numbers for the unfiltered set.
    await page.getByRole('link', { name: 'Audit Logs' }).click();
    await expect(page).toHaveURL(/\/audit-logs$/);
    const card = (title: string) => page.getByText(title, { exact: true }).locator('..');
    await expect(card('Total Events')).toContainText(String(all.total));
    await expect(card('Failures')).toContainText(String(all.failures));
  });

  // Kiritimati is UTC+14 with no daylight saving: for most of the UTC day its date is
  // already "tomorrow". Filtering on the browser's "today" must still find an event that
  // happened just now, and the request must carry that local day's UTC boundaries.
  test.describe('in a timezone far from UTC', () => {
    test.use({ timezoneId: 'Pacific/Kiritimati' });

    test('filtering audit logs on today finds an event created just now', async ({ page }) => {
      const name = `Smoke TZ ${Date.now()}`;
      await openAsAdmin(page);
      const headers = await adminHeaders(page);
      let projectId: string | undefined;

      try {
        const created = await page.request.post('/api/projects', { headers, data: { name } });
        expect(created.status()).toBe(201);
        projectId = ((await created.json()) as { data: { project: ProjectRow } }).data.project.id;

        // Today's date in Kiritimati, and the UTC instants where it starts and ends.
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat('en-US', {
            timeZone: 'Pacific/Kiritimati',
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          })
            .formatToParts(new Date())
            .map((p) => [p.type, p.value])
        );
        const monthIndex = new Date(`${parts.month} 1, 2000`).getMonth();
        const dayStartUtc =
          Date.UTC(Number(parts.year), monthIndex, Number(parts.day)) - 14 * 3600_000;
        const expectedFrom = new Date(dayStartUtc).toISOString();
        const expectedTo = new Date(dayStartUtc + 24 * 3600_000 - 1).toISOString();
        const day = Number(parts.day);
        const suffix =
          day % 10 === 1 && day !== 11
            ? 'st'
            : day % 10 === 2 && day !== 12
              ? 'nd'
              : day % 10 === 3 && day !== 13
                ? 'rd'
                : 'th';
        const dayButton = new RegExp(`${parts.month} ${day}${suffix}, ${parts.year}`);

        await page.getByRole('link', { name: 'Audit Logs' }).click();
        await expect(page).toHaveURL(/\/audit-logs$/);

        // Pick today as both ends of the range.
        await page.getByRole('button', { name: 'Pick a date range' }).click();
        await page.getByRole('button', { name: dayButton }).first().click();
        await page.getByRole('button', { name: dayButton }).first().click();
        await expect(page.getByRole('grid').first()).toBeHidden();

        await page.getByRole('button', { name: 'Advanced Filters' }).click();
        const drawer = page.getByRole('dialog', { name: 'Advanced Filters' });
        await drawer.getByLabel('Entity ID').fill(projectId);
        const listRequest = page.waitForRequest(
          (req) =>
            new URL(req.url()).pathname === '/api/audit-logs' && req.url().includes(projectId!)
        );
        await drawer.getByRole('button', { name: 'Apply Filters' }).click();

        const params = new URL((await listRequest).url()).searchParams;
        expect(params.get('dateFrom')).toBe(expectedFrom);
        expect(params.get('dateTo')).toBe(expectedTo);
        await expect(page.getByRole('row', { name: /PROJECT_CREATED/ })).toBeVisible();
        await expect(page.getByText(/Showing 1-1 of 1 events/)).toBeVisible();
      } finally {
        if (projectId) await page.request.delete(`/api/projects/${projectId}`, { headers });
      }
    });
  });

  // Signs in as a fresh user, so the login rate limit spent here is that user's own
  // and never the seeded accounts'. New users get the USER role by default, which can
  // read users, so the test gives this one a role with no permissions instead.
  test('signed-out visitors go to login, wrong passwords are refused, a user without permissions sees Forbidden and deactivation ends their session', async ({
    page,
    browser,
  }) => {
    const email = `smoke_norole_${Date.now()}@rbac.local`;
    const roleName = `SMOKE_EMPTY_${Date.now()}`;
    const password = 'smoke@1234';

    await openAsAdmin(page);
    const adminToken = await page.evaluate(() => localStorage.getItem('accessToken'));
    expect(adminToken).toBeTruthy();
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    // A signed-out context: without an empty storageState it would inherit the admin session.
    const visitorContext = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const visitor = await visitorContext.newPage();
    try {
      const role = await page.request.post('/api/roles', {
        headers: adminHeaders,
        data: { name: roleName, description: 'Smoke role with no permissions' },
      });
      expect(role.status()).toBe(201);
      const roleId = ((await role.json()) as { data: { role: { id: string } } }).data.role.id;
      const created = await page.request.post('/api/users', {
        headers: adminHeaders,
        data: { name: 'Smoke No Role', email, password, status: 'ACTIVE', roleId },
      });
      expect(created.status()).toBe(201);

      // A signed-out visitor is sent to the login page.
      await visitor.goto('/users');
      await expect(visitor).toHaveURL(/\/login$/);

      // The real API refuses a wrong password and the app stays signed out.
      await visitor.getByLabel('Email').fill(email);
      await visitor.getByLabel('Password').fill('wrong-password');
      const refused = visitor.waitForResponse(
        (res) => res.url().includes('/api/auth/login') && res.request().method() === 'POST'
      );
      await visitor.getByRole('button', { name: 'Login' }).click();
      const refusedRes = await refused;
      expect(refusedRes.status()).toBe(401);
      expect(await refusedRes.json()).toMatchObject({
        ok: false,
        error: { code: 'AUTH_INVALID_CREDENTIALS' },
      });
      await expect(visitor.getByText('Sign-in failed', { exact: true })).toBeVisible();
      await expect(visitor.getByText('Invalid email or password', { exact: true })).toBeVisible();
      await expect(visitor).toHaveURL(/\/login$/);
      expect(await visitor.evaluate(() => localStorage.getItem('accessToken'))).toBeNull();

      // The right password signs in. (The login page sends every sign-in to /, not
      // back to the page first asked for.) A user without users.read gets no Users
      // link, and typing the URL shows Forbidden instead of the page.
      await visitor.getByLabel('Password').fill(password);
      await visitor.getByRole('button', { name: 'Login' }).click();
      await expect(visitor).toHaveURL(/\/$/);
      await expect(visitor.getByRole('link', { name: 'Users' })).toHaveCount(0);
      await visitor.goto('/users');
      await expect(visitor).toHaveURL(/\/users$/);
      await expect(visitor.getByText('Forbidden (403)', { exact: true })).toBeVisible();
      await expect(
        visitor.getByText('You don’t have permission to view users.', { exact: true })
      ).toBeVisible();
      await expect(visitor.getByRole('button', { name: 'Create User' })).toHaveCount(0);

      // The AI endpoints check permissions too: audit insights need audit.read, role
      // recommendations roles.read and policy simulation roles.write or roles.edit.
      // The checks run before any AI call, whether or not OpenAI is configured.
      const visitorToken = await visitor.evaluate(() => localStorage.getItem('accessToken'));
      expect(visitorToken).toBeTruthy();
      const visitorHeaders = { Authorization: `Bearer ${visitorToken}` };
      const aiRefused = [
        await visitor.request.get('/api/ai/audit-insights', { headers: visitorHeaders }),
        await visitor.request.get('/api/ai/role-recommendations', { headers: visitorHeaders }),
        await visitor.request.post('/api/ai/policy-simulation', {
          headers: visitorHeaders,
          data: { roleId, permissionKeys: ['users.read'] },
        }),
      ];
      for (const res of aiRefused) {
        expect(res.status(), res.url()).toBe(403);
        expect(await res.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      }

      // The admin deactivates the user through the UI (a soft delete, not a permanent one).
      await page.getByRole('link', { name: 'Users' }).click();
      await expect(page).toHaveURL(/\/users$/);
      await applySearch(page, email);
      await page
        .getByRole('row', { name: new RegExp(email) })
        .getByRole('button', { name: /Action/i })
        .click();
      await page.getByRole('menuitem', { name: 'Deactivate' }).click();
      const deactivateDialog = page.getByRole('alertdialog', { name: 'Deactivate user?' });
      await deactivateDialog.getByRole('button', { name: 'Deactivate' }).click();
      await expect(page.getByText('User deactivated.', { exact: true })).toBeVisible();

      // The user is kept but stored as inactive.
      await page.reload();
      await applySearch(page, email);
      await expect(page.getByRole('row', { name: new RegExp(email) })).toContainText('INACTIVE');

      // Deactivation revoked the open session: on reload the backend refuses both the
      // access token and the refresh token, and the app returns to the login page.
      const refreshRefused = visitor.waitForResponse(
        (res) => res.url().includes('/api/auth/refresh') && res.request().method() === 'POST'
      );
      await visitor.reload();
      expect((await refreshRefused).status()).toBe(401);
      await expect(visitor).toHaveURL(/\/login$/);
    } finally {
      await visitorContext.close().catch(() => {});
      // The user goes first: a role still assigned to someone may not be deletable.
      await removeUserIfLeft(page, email);
      await removeRoleIfLeft(page, roleName);
    }
  });

  // The smoke stack runs without OPENAI_API_KEY, so no test calls OpenAI: that would be
  // slow, cost money and give different answers each run. Policy simulation works
  // without a key (it falls back to a built-in summary). The other AI endpoints must
  // refuse cleanly with 503 AI_NOT_CONFIGURED, not fail with a 500. Set
  // SMOKE_AI_CONFIGURED=1 when the backend has a key, to skip those 503 checks.
  // The backend allows 20 AI requests per user every 5 minutes, and every dashboard
  // visit already asks for audit insights, so keep the AI requests here few.
  test('AI features run against the real API without OpenAI configured', async ({ page }) => {
    const aiConfigured = process.env.SMOKE_AI_CONFIGURED === '1';

    // The dashboard asks for audit insights by itself when the admin opens it.
    const insights = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/api/ai/audit-insights'
    );
    await openAsAdmin(page);
    const insightsRes = await insights;
    if (!aiConfigured) {
      expect(insightsRes.status()).toBe(503);
      expect(await insightsRes.json()).toMatchObject({
        ok: false,
        error: { code: 'AI_NOT_CONFIGURED' },
      });
    }

    const headers = await adminHeaders(page);
    if (!aiConfigured) {
      const notConfigured = [
        await page.request.post('/api/ai/assistant', {
          headers,
          data: { prompt: 'How many users are inactive?' },
        }),
        await page.request.get('/api/ai/role-recommendations', { headers }),
      ];
      for (const res of notConfigured) {
        expect(res.status(), res.url()).toBe(503);
        expect(await res.json()).toMatchObject({ ok: false, error: { code: 'AI_NOT_CONFIGURED' } });
      }
    }

    // Simulate a change to the seeded VIEWER role: add users.write and drop audit.read.
    // A simulation only reports the impact; it must not change the role.
    type RoleRow = { id: string; name: string; permissions: Array<{ key: string }> };
    const readViewerRole = async () => {
      const res = await page.request.get('/api/roles', { headers, params: { search: 'VIEWER' } });
      expect(res.status()).toBe(200);
      const role = ((await res.json()) as { data: { roles: RoleRow[] } }).data.roles.find(
        (r) => r.name === 'VIEWER'
      );
      return role && { id: role.id, keys: role.permissions.map((p) => p.key).sort() };
    };
    const viewerRole = await readViewerRole();
    expect(viewerRole).toBeDefined();
    expect(viewerRole!.keys).toContain('audit.read');

    const aiUsage = { action: 'AI_FEATURE_USED', entityId: viewerRole!.id };
    const usageBefore = (await listAuditLogs(page, headers, { ...aiUsage, limit: 1 })).meta.total;

    const simulate = (permissionKeys: string[]) =>
      page.request.post('/api/ai/policy-simulation', {
        headers,
        data: { roleId: viewerRole!.id, permissionKeys },
      });
    const proposed = [
      'users.read',
      'users.write',
      'projects.read',
      'roles.read',
      'permissions.read',
    ];
    const simulation = await simulate(proposed);
    expect(
      simulation.status(),
      simulation.status() === 429
        ? 'The backend AI rate limit (20 requests per user every 5 minutes) is used up: wait, or run docker compose restart api'
        : undefined
    ).toBe(200);
    const result = (
      (await simulation.json()) as {
        data: {
          role: { id: string; name: string };
          currentPermissionKeys: string[];
          proposedPermissionKeys: string[];
          addedPermissionKeys: string[];
          removedPermissionKeys: string[];
          summary: string;
        };
      }
    ).data;
    expect(result.role).toMatchObject({ id: viewerRole!.id, name: 'VIEWER' });
    expect(result.currentPermissionKeys).toContain('audit.read');
    expect(result.currentPermissionKeys).not.toContain('users.write');
    expect([...result.proposedPermissionKeys].sort()).toEqual([...proposed].sort());
    expect(result.addedPermissionKeys).toEqual(['users.write']);
    expect(result.removedPermissionKeys).toEqual(['audit.read']);
    expect(result.summary.trim()).not.toBe('');

    // The backend recorded the AI use in the audit log, against the simulated role.
    const usage = await listAuditLogs(page, headers, { ...aiUsage, limit: 1 });
    expect(usage.meta.total).toBe(usageBefore + 1);
    expect(usage.items[0].actor?.email).toBe(ADMIN_EMAIL);

    // An unknown permission key is refused instead of being simulated.
    const invalid = await simulate(['users.read', 'smoke.not_a_permission']);
    expect(invalid.status()).toBe(400);
    expect(await invalid.json()).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });

    // The role itself is unchanged: it still has exactly the permissions it had.
    expect(await readViewerRole()).toEqual(viewerRole);
  });
});

test('the real API refuses user writes from a viewer', async ({ page }) => {
  await signIn(page, VIEWER_EMAIL, VIEWER_PASSWORD);

  // The UI hides write actions for the viewer...
  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByRole('button', { name: 'Create User' })).toBeDisabled();

  // ...and the backend enforces it even when the request is sent directly.
  const token = await page.evaluate(() => localStorage.getItem('accessToken'));
  expect(token).toBeTruthy();
  const headers = { Authorization: `Bearer ${token}` };

  const list = await page.request.get('/api/users', { params: { search: ADMIN_EMAIL }, headers });
  expect(list.status()).toBe(200);
  const listBody = (await list.json()) as {
    data: { items: Array<{ id: string; email: string; name: string }> };
  };
  const admin = listBody.data.items.find((u) => u.email === ADMIN_EMAIL);
  expect(admin).toBeDefined();

  const email = `smoke_forbidden_${Date.now()}@rbac.local`;
  const create = await page.request.post('/api/users', {
    headers,
    data: { name: 'Should Not Exist', email, password: 'smoke@1234', status: 'ACTIVE' },
  });
  expect(create.status()).toBe(403);
  expect(await create.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });

  const update = await page.request.patch(`/api/users/${admin!.id}`, {
    headers,
    data: { name: 'Hijacked', email: ADMIN_EMAIL, status: 'INACTIVE' },
  });
  expect(update.status()).toBe(403);

  const remove = await page.request.delete(`/api/users/${admin!.id}/permanent`, { headers });
  expect(remove.status()).toBe(403);

  // The viewer can read projects but not change them. The permission check runs before
  // the id is looked up, so an unknown id still gets 403.
  const unknownId = '00000000-0000-4000-8000-000000000000';
  const projectWrites = [
    await page.request.post('/api/projects', { headers, data: { name: 'Should Not Exist' } }),
    await page.request.patch(`/api/projects/${unknownId}`, { headers, data: { name: 'Nope' } }),
    await page.request.delete(`/api/projects/${unknownId}`, { headers }),
  ];
  for (const res of projectWrites) {
    expect(res.status(), res.url()).toBe(403);
  }

  // Nothing changed in the database.
  const after = await page.request.get('/api/users', { params: { search: email }, headers });
  const afterBody = (await after.json()) as { data: { items: unknown[] } };
  expect(afterBody.data.items).toHaveLength(0);
  const adminAfter = await page.request.get('/api/users', {
    params: { search: ADMIN_EMAIL },
    headers,
  });
  const adminAfterBody = (await adminAfter.json()) as typeof listBody;
  expect(adminAfterBody.data.items.find((u) => u.email === ADMIN_EMAIL)?.name).toBe(admin!.name);
});

test('the real API lets an editor edit users but refuses user and role writes it lacks', async ({
  page,
}) => {
  await signIn(page, EDITOR_EMAIL, EDITOR_PASSWORD);

  // The UI offers the editor no user creation...
  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByRole('button', { name: 'Create User' })).toBeDisabled();

  const token = await page.evaluate(() => localStorage.getItem('accessToken'));
  expect(token).toBeTruthy();
  const headers = { Authorization: `Bearer ${token}` };

  type UserList = { data: { items: Array<{ id: string; email: string; name: string }> } };
  const findViewer = async () => {
    const res = await page.request.get('/api/users', { params: { search: VIEWER_EMAIL }, headers });
    expect(res.status()).toBe(200);
    return ((await res.json()) as UserList).data.items.find((u) => u.email === VIEWER_EMAIL);
  };
  const viewer = await findViewer();
  expect(viewer).toBeDefined();

  // users.edit lets the editor change a user, and the change is stored.
  const editedName = `Viewer Smoke ${Date.now()}`;
  try {
    const update = await page.request.patch(`/api/users/${viewer!.id}`, {
      headers,
      data: { name: editedName },
    });
    expect(update.status()).toBe(200);
    expect((await findViewer())?.name).toBe(editedName);
  } finally {
    await page.request.patch(`/api/users/${viewer!.id}`, {
      headers,
      data: { name: viewer!.name },
    });
  }
  expect((await findViewer())?.name).toBe(viewer!.name);

  // ...but the editor has no users.write or roles.write. The permission check runs
  // before validation, so empty bodies and an unknown id still get 403, and a broken
  // check fails with 400 or 404 instead of creating or deleting anything.
  const unknownId = '00000000-0000-4000-8000-000000000000';
  const forbidden = [
    await page.request.post('/api/users', { headers, data: {} }),
    await page.request.delete(`/api/users/${unknownId}/permanent`, { headers }),
    await page.request.post('/api/roles', { headers, data: {} }),
    await page.request.delete(`/api/roles/${unknownId}/permanent`, { headers }),
    await page.request.post('/api/roles/assign', { headers, data: {} }),
    await page.request.post('/api/projects', { headers, data: {} }),
    await page.request.delete(`/api/projects/${unknownId}`, { headers }),
  ];
  for (const res of forbidden) {
    expect(res.status(), res.url()).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
  }

  // projects.edit does let the editor past the check for a rename: an unknown id gets
  // 404 from the lookup, not 403.
  const renameUnknown = await page.request.patch(`/api/projects/${unknownId}`, {
    headers,
    data: { name: 'Smoke Rename' },
  });
  expect(renameUnknown.status()).toBe(404);
});

test('the real API refreshes an expired session and revokes it on logout', async ({ page }) => {
  await signIn(page);
  const readTokens = () =>
    page.evaluate(() => ({
      access: localStorage.getItem('accessToken'),
      refresh: localStorage.getItem('refreshToken'),
    }));
  const original = await readTokens();
  expect(original.access).toBeTruthy();
  expect(original.refresh).toBeTruthy();

  // Make the access token unusable. On reload /api/auth/me gets a 401, so the client
  // has to swap the refresh token for a new pair with the real backend.
  await page.evaluate(() => localStorage.setItem('accessToken', 'invalid.access.token'));
  const refreshed = page.waitForResponse(
    (res) => res.url().includes('/api/auth/refresh') && res.request().method() === 'POST'
  );
  await page.reload();
  expect((await refreshed).status()).toBe(200);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Total Users', { exact: true })).toBeVisible();

  const rotated = await readTokens();
  expect(rotated.access).toBeTruthy();
  expect(rotated.access).not.toBe('invalid.access.token');
  expect(rotated.refresh).toBeTruthy();
  expect(rotated.refresh).not.toBe(original.refresh);

  // Refresh tokens are single use: the one that was just rotated is refused.
  const reuse = await page.request.post('/api/auth/refresh', {
    data: { refreshToken: original.refresh },
  });
  expect(reuse.status()).toBe(401);

  // Logging out through the UI revokes the current session on the backend.
  const loggedOut = page.waitForResponse(
    (res) => res.url().includes('/api/auth/logout') && res.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'User menu' }).click();
  await page.getByRole('button', { name: 'Logout' }).click();
  expect((await loggedOut).ok()).toBe(true);
  await expect(page).toHaveURL(/\/login$/);
  expect(await readTokens()).toEqual({ access: null, refresh: null });

  const afterLogout = await page.request.post('/api/auth/refresh', {
    data: { refreshToken: rotated.refresh },
  });
  expect(afterLogout.status()).toBe(401);
  expect(await afterLogout.json()).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
});

// Reads the admin's access token from the page, so API checks spend no extra sign-in.
async function adminHeaders(page: Page) {
  const token = await page.evaluate(() => localStorage.getItem('accessToken'));
  expect(token).toBeTruthy();
  return { Authorization: `Bearer ${token}` };
}

type AuditLogList = {
  items: Array<{ id: string; action: string; entityId: string | null; actor?: { email: string } }>;
  meta: { page: number; limit: number; total: number; hasNext: boolean };
};

// Lists audit log entries straight from the API with the given filters.
async function listAuditLogs(
  page: Page,
  headers: Record<string, string>,
  params: Record<string, string | number>
): Promise<AuditLogList> {
  const res = await page.request.get('/api/audit-logs', { headers, params });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: AuditLogList }).data;
}

type ProjectRow = { id: string; name: string; isArchived: boolean };

// Lists projects straight from the API, up to the backend's page size limit.
async function listProjects(
  page: Page,
  headers: Record<string, string>,
  params: Record<string, string | number>
): Promise<{ items: ProjectRow[] }> {
  const res = await page.request.get('/api/projects', {
    headers,
    params: { limit: 100, ...params },
  });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { items: ProjectRow[] } }).data;
}

// Maps the seeded role names to their ids.
async function listRoleIds(page: Page, headers: Record<string, string>) {
  const res = await page.request.get('/api/roles', { headers, params: { limit: 100 } });
  expect(res.status()).toBe(200);
  const roles = ((await res.json()) as { data: { roles: Array<{ id: string; name: string }> } })
    .data.roles;
  return Object.fromEntries(roles.map((r) => [r.name, r.id])) as Record<string, string>;
}

// Deletes the smoke user through the API if the UI flow failed before deleting it,
// reusing the browser's access token so no extra sign-in is spent.
async function removeUserIfLeft(page: Page, email: string) {
  const token = await page.evaluate(() => localStorage.getItem('accessToken')).catch(() => null);
  if (!token) return;
  const headers = { Authorization: `Bearer ${token}` };

  const list = await page.request.get('/api/users', { params: { search: email }, headers });
  if (!list.ok()) return;
  const body = (await list.json()) as { data?: { items?: Array<{ id: string; email: string }> } };
  for (const user of body.data?.items ?? []) {
    if (user.email === email) {
      await page.request.delete(`/api/users/${user.id}/permanent`, { headers });
    }
  }
}

// Deletes the smoke role through the API if the UI flow failed before deleting it.
async function removeRoleIfLeft(page: Page, roleName: string) {
  const token = await page.evaluate(() => localStorage.getItem('accessToken')).catch(() => null);
  if (!token) return;
  const headers = { Authorization: `Bearer ${token}` };

  const list = await page.request.get('/api/roles', { params: { search: roleName }, headers });
  if (!list.ok()) return;
  const body = (await list.json()) as { data?: { roles?: Array<{ id: string; name: string }> } };
  for (const role of body.data?.roles ?? []) {
    if (role.name === roleName) {
      await page.request.delete(`/api/roles/${role.id}/permanent`, { headers });
    }
  }
}
