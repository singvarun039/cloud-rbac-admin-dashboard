import { expect, type Page, type Route } from '@playwright/test';

// Shared API stubs for the e2e specs. Not a spec file, so Playwright does not run it.

export const ADMIN_PERMISSIONS = [
  'users.read',
  'users.write',
  'users.edit',
  'roles.read',
  'roles.write',
  'roles.edit',
  'projects.read',
  'audit.read',
  'permissions.read',
];

export function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

// Fulfills a request with the backend's error envelope.
export function jsonError(route: Route, status: number, code: string, message: string) {
  return json(route, { ok: false, error: { code, message }, requestId: `req-${code}` }, status);
}

// Matches API requests by pathname only, so Vite source files such as /src/api/users.ts never match.
export function apiPath(matcher: (pathname: string) => boolean) {
  return (url: URL) => matcher(url.pathname);
}

// Stubs login, session and dashboard endpoints for an admin with the given permissions.
export async function stubAdminSession(page: Page, permissions: string[] = ADMIN_PERMISSIONS) {
  const user = { id: 'user-1', email: 'rbac_admin@rbac.local', name: 'Admin' };

  await page.route('**/api/auth/login', (route) =>
    json(route, {
      ok: true,
      data: { accessToken: 'access-token', refreshToken: 'refresh-token', user },
      requestId: 'req-login',
    })
  );

  await page.route('**/api/auth/me', (route) =>
    json(route, { ok: true, data: { user, permissions }, requestId: 'req-me' })
  );

  await page.route('**/api/dashboard/summary**', (route) =>
    json(route, {
      ok: true,
      data: {
        kpis: { usersTotal: 3, rolesTotal: 3, projectsTotal: 4, auditTotalWindow: 12 },
        auditTrend: [
          { date: '2026-04-10', count: 2 },
          { date: '2026-04-11', count: 5 },
        ],
        recentAudit: [],
      },
      requestId: 'req-dashboard',
    })
  );

  await page.route('**/api/ai/audit-insights**', (route) =>
    json(route, {
      ok: true,
      data: {
        windowDays: 14,
        answer: 'Summary: Access activity looks stable',
        sources: [],
        analytics: {
          totalEvents: 12,
          totalFailures: 1,
          peakDay: { date: '2026-04-11', count: 5 },
          latestDay: { date: '2026-04-11', count: 5 },
          topActions: [{ action: 'LOGIN_SUCCESS', count: 5 }],
          topActors: [{ actor: 'rbac_admin@rbac.local', count: 5 }],
          recentFailures: [],
        },
      },
      requestId: 'req-audit-insights',
    })
  );

  // Defaults for calls several pages make. Playwright uses the most recently added
  // matching route, so a spec that stubs these paths itself overrides them.
  await page.route(
    apiPath((p) => p === '/api/audit-logs/summary'),
    (route) =>
      json(route, {
        ok: true,
        data: { total: 0, last24h: 0, failures: 0 },
        requestId: 'req-audit-summary',
      })
  );

  // The projects page loads users to show owner emails.
  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) =>
      json(route, {
        ok: true,
        data: { items: [], meta: { page: 1, limit: 100, total: 0, hasNext: false } },
        requestId: 'req-users-default',
      })
  );
}

// Signs in through the login form and opens a page from the sidebar.
export async function loginAndOpen(page: Page, linkName: string, urlPattern: RegExp) {
  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();

  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('link', { name: linkName }).click();
  await expect(page).toHaveURL(urlPattern);
}

// Opens the row's "Action" dropdown and picks a menu item.
export async function openRowAction(page: Page, rowName: RegExp, item: string | RegExp) {
  await page
    .getByRole('row', { name: rowName })
    .getByRole('button', { name: /Action/i })
    .click();
  await page.getByRole('menuitem', { name: item }).click();
}
