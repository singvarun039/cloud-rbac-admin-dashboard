import { expect, test } from '@playwright/test';
import { apiPath, json, stubAdminSession } from './support/stubs';

// At phone width the sidebar is hidden and the navigation lives in a drawer
// opened from the header.

// Reduced motion makes the drawer open and close instantly instead of sliding.
test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });

function emptyList(requestId: string) {
  return {
    ok: true,
    data: { items: [], meta: { page: 1, limit: 10, total: 0, hasNext: false } },
    requestId,
  };
}

test.beforeEach(async ({ page }) => {
  await stubAdminSession(page);
  await page.route(
    apiPath((p) => p === '/api/users'),
    (route) => json(route, emptyList('req-users'))
  );
  await page.route(
    apiPath((p) => p === '/api/projects'),
    (route) => json(route, emptyList('req-projects'))
  );
  await page.route(
    apiPath((p) => p === '/api/audit-logs'),
    (route) => json(route, emptyList('req-audit-logs'))
  );
  await page.route(
    apiPath((p) => p === '/api/roles'),
    (route) =>
      json(route, {
        ok: true,
        data: { roles: [], page: 1, limit: 10, total: 0, totalPages: 1 },
        requestId: 'req-roles',
      })
  );
});

test('on a phone the sidebar collapses into a drawer that navigates between pages', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('rbac_admin@rbac.local');
  await page.getByLabel('Password').fill('rbac@1234');
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);

  const banner = page.getByRole('banner');
  const openNav = page.getByRole('button', { name: 'Open navigation' });
  const drawerNav = page.getByRole('dialog').getByRole('navigation', { name: 'Primary' });

  // The desktop sidebar is not shown, so no nav link is visible until the drawer opens.
  await expect(openNav).toBeVisible();
  await expect(page.getByRole('link', { name: 'Users' })).toBeHidden();

  for (const [link, url] of [
    ['Users', /\/users$/],
    ['Roles', /\/roles$/],
    ['Projects', /\/projects$/],
    ['Audit Logs', /\/audit-logs$/],
    ['Dashboard', /\/$/],
  ] as const) {
    await openNav.click();
    await expect(drawerNav).toBeVisible();
    await drawerNav.getByRole('link', { name: link }).click();

    // Picking a page closes the drawer and shows that page.
    await expect(page).toHaveURL(url);
    await expect(drawerNav).toBeHidden();
    await expect(banner.getByText(link, { exact: true })).toBeVisible();
  }

  // The close button dismisses the drawer without navigating.
  await openNav.click();
  await expect(drawerNav).toBeVisible();
  await page.getByRole('button', { name: 'Close navigation' }).click();
  await expect(drawerNav).toBeHidden();
  await expect(page).toHaveURL(/\/$/);
});
