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

// Users API that only accepts the refreshed token, as if the login token had expired.
async function stubUsersRequiringToken(page: Page, validToken: string) {
  const seenTokens: string[] = [];
  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) => {
      const auth = route.request().headers()['authorization'] ?? '';
      seenTokens.push(auth);
      return auth === `Bearer ${validToken}`
        ? json(route, USERS_PAGE)
        : jsonError(route, 401, 'UNAUTHORIZED', 'Access token expired');
    }
  );
  return seenTokens;
}

function storedTokens(page: Page) {
  return page.evaluate(() => ({
    accessToken: localStorage.getItem('accessToken'),
    refreshToken: localStorage.getItem('refreshToken'),
  }));
}

test('an expired access token is refreshed and the request retried without leaving the page', async ({
  page,
}) => {
  const refreshBodies: unknown[] = [];

  await stubAdminSession(page);
  const seenTokens = await stubUsersRequiringToken(page, 'new-access-token');
  await page.route('**/api/auth/refresh', (route) => {
    refreshBodies.push(route.request().postDataJSON());
    return json(route, {
      ok: true,
      data: { accessToken: 'new-access-token', refreshToken: 'new-refresh-token' },
      requestId: 'req-refresh',
    });
  });

  await loginAndOpen(page, 'Users', /\/users$/);

  await expect(page.getByText('Viewer User', { exact: true })).toBeVisible();
  await expect(page.getByText('Access token expired')).toHaveCount(0);
  expect(refreshBodies).toEqual([{ refreshToken: 'refresh-token' }]);
  expect(seenTokens[0]).toBe('Bearer access-token');
  await expect.poll(() => seenTokens.at(-1)).toBe('Bearer new-access-token');
  expect(await storedTokens(page)).toEqual({
    accessToken: 'new-access-token',
    refreshToken: 'new-refresh-token',
  });
});

test('when the refresh token is also rejected the user is signed out and sent to login', async ({
  page,
}) => {
  await stubAdminSession(page);
  await stubUsersRequiringToken(page, 'never-issued');
  await page.route('**/api/auth/refresh', (route) =>
    jsonError(route, 401, 'UNAUTHORIZED', 'Refresh token expired')
  );
  await page.route('**/api/auth/logout', (route) =>
    json(route, { ok: true, data: {}, requestId: 'req-logout' })
  );

  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);

  // Opening Users triggers the 401 -> failed refresh -> logout chain.
  await page.getByRole('link', { name: 'Users' }).click();

  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(await storedTokens(page)).toEqual({ accessToken: null, refreshToken: null });

  // With the session gone, protected routes keep redirecting to login.
  await page.goto('/users');
  await expect(page).toHaveURL(/\/login$/);
});

test('requests that fail together while the token is expired share one refresh and are all retried', async ({
  page,
}) => {
  const rejected: string[] = [];
  const retried: string[] = [];
  let refreshCalls = 0;
  let tokenExpired = false;

  await stubAdminSession(page);

  // Once the login token "expires", these endpoints accept only the refreshed token.
  for (const path of ['/api/users', '/api/roles']) {
    await page.route(
      apiPath((p) => p === path),
      (route) => {
        const auth = route.request().headers()['authorization'];
        if (tokenExpired && auth !== 'Bearer new-access-token') {
          rejected.push(path);
          return jsonError(route, 401, 'UNAUTHORIZED', 'Access token expired');
        }
        if (tokenExpired) retried.push(path);
        return json(route, {
          ok: true,
          data: { items: [], meta: { page: 1, limit: 10, total: 0, hasNext: false } },
          requestId: `req-${path}`,
        });
      }
    );
  }

  // Hold the refresh until both requests have failed, so the second one has to wait in the
  // queue instead of starting a refresh of its own.
  await page.route('**/api/auth/refresh', async (route) => {
    refreshCalls += 1;
    await expect.poll(() => rejected.length, { timeout: 5000 }).toBeGreaterThanOrEqual(2);
    return json(route, {
      ok: true,
      data: { accessToken: 'new-access-token', refreshToken: 'new-refresh-token' },
      requestId: 'req-refresh',
    });
  });

  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);

  // No page fires two calls at the same moment, so send two in parallel through the app's own
  // API client. Vite serves the same module instance the app uses, so its interceptors and
  // the shared refresh queue are the real ones.
  tokenExpired = true;
  const statuses = await page.evaluate(async () => {
    // A URL served by the Vite dev server, not a file path, so TypeScript can't resolve it:
    // keep it in a variable and take the module's type from the source file instead.
    const clientUrl = '/src/api/client.ts';
    const { api } = (await import(
      /* @vite-ignore */ clientUrl
    )) as typeof import('../../src/api/client');
    const responses = await Promise.all([api.get('/api/users'), api.get('/api/roles')]);
    return responses.map((r) => r.status);
  });

  expect(statuses).toEqual([200, 200]);
  expect(refreshCalls).toBe(1);
  expect([...rejected].sort()).toEqual(['/api/roles', '/api/users']);
  expect([...retried].sort()).toEqual(['/api/roles', '/api/users']);
  expect(await storedTokens(page)).toEqual({
    accessToken: 'new-access-token',
    refreshToken: 'new-refresh-token',
  });
  // The user is still signed in on the same page.
  await expect(page).toHaveURL(/\/$/);
});
