import { expect, test, type Page } from '@playwright/test';
import { apiPath, json, jsonError, loginAndOpen, stubAdminSession } from './support/stubs';

const USERS_PAGE = {
  ok: true,
  data: {
    items: [
      {
        id: 'user-viewer',
        name: 'Viewer User',
        email: 'rbac_viewer@rbac.local',
        status: 'ACTIVE',
        roles: [{ id: 'role-viewer', name: 'VIEWER' }],
        createdAt: '2026-04-10T10:00:00.000Z',
        updatedAt: '2026-04-11T10:00:00.000Z',
      },
    ],
    meta: { page: 1, limit: 10, total: 1, hasNext: false },
  },
  requestId: 'req-users',
};

function storedTokens(page: Page) {
  return page.evaluate(() => ({
    accessToken: localStorage.getItem('accessToken'),
    refreshToken: localStorage.getItem('refreshToken'),
  }));
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) => json(route, USERS_PAGE)
  );
});

test('reloading a protected page keeps the session and the user permissions', async ({ page }) => {
  let meCalls = 0;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/auth/me') meCalls += 1;
  });

  await loginAndOpen(page, 'Users', /\/users$/);
  await expect(page.getByText('Viewer User', { exact: true })).toBeVisible();
  const callsBeforeReload = meCalls;

  await page.reload();

  // The boot step re-reads the stored token and rehydrates the user from /me.
  await expect(page).toHaveURL(/\/users$/);
  await expect.poll(() => meCalls).toBeGreaterThan(callsBeforeReload);
  await expect(page.getByText('Viewer User', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create User' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Roles' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Audit Logs' })).toBeVisible();
  expect(await storedTokens(page)).toEqual({
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
  });
});

test('a rejected token on reload is refreshed and the user stays on the page', async ({ page }) => {
  await loginAndOpen(page, 'Users', /\/users$/);

  // From now on /me only accepts the refreshed token.
  await page.route('**/api/auth/me', (route) => {
    const auth = route.request().headers()['authorization'] ?? '';
    return auth === 'Bearer new-access-token'
      ? json(route, {
          ok: true,
          data: {
            user: { id: 'user-1', email: 'rbac_admin@rbac.local', name: 'Admin' },
            permissions: ['users.read', 'users.write', 'users.edit'],
          },
          requestId: 'req-me',
        })
      : jsonError(route, 401, 'UNAUTHORIZED', 'Access token expired');
  });
  await page.route('**/api/auth/refresh', (route) =>
    json(route, {
      ok: true,
      data: { accessToken: 'new-access-token', refreshToken: 'new-refresh-token' },
      requestId: 'req-refresh',
    })
  );

  await page.reload();

  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByText('Viewer User', { exact: true })).toBeVisible();
  // The refreshed /me returned fewer permissions, and the sidebar follows them.
  await expect(page.getByRole('link', { name: 'Roles' })).toHaveCount(0);
  await expect
    .poll(() => storedTokens(page))
    .toEqual({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
    });
});

test('when the session cannot be restored on reload the tokens are cleared and login is shown', async ({
  page,
}) => {
  await loginAndOpen(page, 'Users', /\/users$/);

  await page.route('**/api/auth/me', (route) =>
    jsonError(route, 401, 'UNAUTHORIZED', 'Access token expired')
  );
  await page.route('**/api/auth/refresh', (route) =>
    jsonError(route, 401, 'UNAUTHORIZED', 'Refresh token expired')
  );
  await page.route('**/api/auth/logout', (route) =>
    json(route, { ok: true, data: {}, requestId: 'req-logout' })
  );

  await page.reload();

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect.poll(() => storedTokens(page)).toEqual({ accessToken: null, refreshToken: null });

  await page.goto('/users');
  await expect(page).toHaveURL(/\/login$/);
});
