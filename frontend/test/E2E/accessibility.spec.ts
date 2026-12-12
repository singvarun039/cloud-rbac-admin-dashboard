import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  ADMIN_PERMISSIONS,
  apiPath,
  json,
  loginAndOpen,
  openRowAction,
  stubAdminSession,
} from './support/stubs';

// Scans each main page, and each modal or side sheet once it is open, with axe
// against WCAG 2.1 A and AA. The API is stubbed so every page renders real rows.

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function expectNoA11yViolations(page: Page, scope?: string) {
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS);
  if (scope) builder = builder.include(scope);
  const { violations } = await builder.analyze();

  // A readable list on failure: rule, impact and the first few offending nodes.
  const summary = violations.map((v) => ({
    rule: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 5).map((n) => `${n.target.join(' ')}  ${n.html.slice(0, 160)}`),
  }));
  expect(summary).toEqual([]);
}

const USERS = [
  {
    id: 'user-1',
    name: 'Admin',
    email: 'rbac_admin@rbac.local',
    status: 'ACTIVE',
    roles: [{ id: 'role-admin', name: 'ADMIN' }],
    roleId: 'role-admin',
    roleName: 'ADMIN',
    createdAt: '2026-04-09T10:00:00.000Z',
    updatedAt: '2026-04-11T10:00:00.000Z',
  },
  {
    id: 'user-viewer',
    name: 'Viewer User',
    email: 'rbac_viewer@rbac.local',
    status: 'ACTIVE',
    roles: [{ id: 'role-viewer', name: 'VIEWER' }],
    roleId: 'role-viewer',
    roleName: 'VIEWER',
    createdAt: '2026-04-10T10:00:00.000Z',
    updatedAt: '2026-04-11T10:00:00.000Z',
  },
];

const ROLES = [
  {
    id: 'role-admin',
    name: 'ADMIN',
    description: 'Full system access',
    permissions: [
      { id: 'perm-users-read', key: 'users.read' },
      { id: 'perm-roles-write', key: 'roles.write' },
    ],
    permissionCount: 2,
  },
  {
    id: 'role-auditor',
    name: 'AUDITOR',
    description: 'Reads audit logs',
    permissions: [{ id: 'perm-audit-read', key: 'audit.read' }],
    permissionCount: 1,
  },
];

const PERMISSIONS = [
  { id: 'perm-users-read', key: 'users.read', description: 'Read users' },
  { id: 'perm-roles-write', key: 'roles.write', description: 'Write roles' },
  { id: 'perm-audit-read', key: 'audit.read', description: 'Read audit logs' },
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
  {
    id: 'project-2',
    name: 'Legacy API',
    ownerId: 'user-1',
    isArchived: true,
    createdAt: '2026-04-08T10:00:00.000Z',
    updatedAt: '2026-04-10T10:00:00.000Z',
  },
];

const LOGS = [
  {
    id: 'log-1',
    createdAt: '2026-04-11T09:00:00.000Z',
    action: 'LOGIN_SUCCESS',
    actorUserId: 'user-1',
    actor: { id: 'user-1', email: 'rbac_admin@rbac.local', name: 'Admin' },
    entityType: 'user',
    entityId: 'user-1',
    requestId: 'req-login-1',
    meta: { method: 'password' },
    ipAddress: '10.0.0.1',
    userAgent: 'Mozilla/5.0',
  },
];

function list(items: unknown[], requestId: string) {
  return {
    ok: true,
    data: { items, meta: { page: 1, limit: 10, total: items.length, hasNext: false } },
    requestId,
  };
}

async function stubPageApis(page: Page) {
  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) => json(route, list(USERS, 'req-users'))
  );
  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) =>
      json(route, {
        ok: true,
        data: { roles: ROLES, page: 1, limit: 10, total: ROLES.length, totalPages: 1 },
        requestId: 'req-roles',
      })
  );
  await page.route(
    apiPath((p) => p === '/api/permissions'),
    (route) => json(route, { ok: true, data: { permissions: PERMISSIONS }, requestId: 'req-perms' })
  );
  await page.route(
    apiPath((p) => p === '/api/projects'),
    (route) => json(route, list(PROJECTS, 'req-projects'))
  );
  await page.route(
    apiPath((p) => p === '/api/audit-logs'),
    (route) => json(route, list(LOGS, 'req-audit-logs'))
  );
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
  await stubPageApis(page);
});

test('sign-in page has no accessibility violations', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expectNoA11yViolations(page);
});

test('dashboard has no accessibility violations', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Total Users', { exact: true })).toBeVisible();
  await expect(page.getByText('Access activity looks stable')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('users page and its dialogs have no accessibility violations', async ({ page }) => {
  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByText('Viewer User', { exact: true })).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Create User' }).click();
  const create = page.getByRole('dialog', { name: 'Create user' });
  await expect(create).toBeVisible();
  await expectNoA11yViolations(page, '[role="dialog"]');
  await page.keyboard.press('Escape');
  await expect(create).toBeHidden();

  await openRowAction(page, /Viewer User/, 'Edit');
  const edit = page.getByRole('dialog', { name: 'Edit user' });
  await expect(edit.locator('input[type="email"]')).toHaveValue('rbac_viewer@rbac.local');
  await expectNoA11yViolations(page, '[role="dialog"]');
  await page.keyboard.press('Escape');
  await expect(edit).toBeHidden();

  await openRowAction(page, /Viewer User/, 'View');
  await expect(page.getByText('User details', { exact: true })).toBeVisible();
  await expectNoA11yViolations(page, '[role="dialog"]');
  await page.keyboard.press('Escape');
  await expect(page.getByText('User details', { exact: true })).toBeHidden();

  await openRowAction(page, /Viewer User/, 'Delete');
  const remove = page.getByRole('alertdialog', { name: 'Delete user permanently?' });
  await expect(remove).toBeVisible();
  await expectNoA11yViolations(page, '[role="alertdialog"]');
});

test('roles page and its dialogs have no accessibility violations', async ({ page }) => {
  await loginAndOpen(page, 'Roles', /\/roles$/);
  await expect(page.getByText('AUDITOR', { exact: true })).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Create Role' }).click();
  const create = page.getByRole('dialog', { name: 'Create role' });
  await expect(create).toBeVisible();
  await expectNoA11yViolations(page, '[role="dialog"]');
  await page.keyboard.press('Escape');
  await expect(create).toBeHidden();

  await openRowAction(page, /AUDITOR/, 'View');
  const sheet = page.getByRole('dialog', { name: 'Role details' });
  await expect(sheet.getByText('audit.read', { exact: true })).toBeVisible();
  await expectNoA11yViolations(page, '[role="dialog"]');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();

  await openRowAction(page, /AUDITOR/, /Assign Permissions/i);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: /Assign permissions: AUDITOR/i })).toBeVisible();
  await expect(page.getByText('Selected: 1').first()).toBeVisible();
  await expectNoA11yViolations(page, '[role="dialog"]');
  await page.keyboard.press('Escape');

  await openRowAction(page, /AUDITOR/, 'Delete');
  const remove = page.getByRole('alertdialog', { name: 'Delete role permanently?' });
  await expect(remove).toBeVisible();
  await expectNoA11yViolations(page, '[role="alertdialog"]');
});

test('projects page and its dialogs have no accessibility violations', async ({ page }) => {
  // Write access, so the create, edit and archive dialogs can be opened.
  await stubAdminSession(page, [...ADMIN_PERMISSIONS, 'projects.write', 'projects.edit']);
  await loginAndOpen(page, 'Projects', /\/projects$/);
  await expect(page.getByText('Platform Core', { exact: true })).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Create Project' }).click();
  const create = page.getByRole('dialog', { name: 'Create project' });
  await expect(create).toBeVisible();
  await expectNoA11yViolations(page, '[role="dialog"]');
  await page.keyboard.press('Escape');
  await expect(create).toBeHidden();

  await openRowAction(page, /Platform Core/, 'Edit');
  const edit = page.getByRole('dialog', { name: 'Edit project' });
  await expect(edit.getByLabel('Name')).toHaveValue('Platform Core');
  await expectNoA11yViolations(page, '[role="dialog"]');
  await page.keyboard.press('Escape');
  await expect(edit).toBeHidden();

  await openRowAction(page, /Platform Core/, 'Archive');
  const archive = page.getByRole('alertdialog', { name: 'Archive project?' });
  await expect(archive).toBeVisible();
  await expectNoA11yViolations(page, '[role="alertdialog"]');
});

test('audit logs page and the log details sheet have no accessibility violations', async ({
  page,
}) => {
  await loginAndOpen(page, 'Audit Logs', /\/audit-logs$/);
  await expect(page.getByRole('cell', { name: 'LOGIN_SUCCESS', exact: true })).toBeVisible();
  await expectNoA11yViolations(page);

  await openRowAction(page, /LOGIN_SUCCESS/, 'View');
  const sheet = page.getByRole('dialog', { name: 'Audit log details' });
  await expect(sheet.getByText('req-login-1').first()).toBeVisible();
  await expectNoA11yViolations(page, '[role="dialog"]');
});
