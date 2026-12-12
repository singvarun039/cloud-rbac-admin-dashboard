import { expect, test, type Page } from '@playwright/test';

// Runs against the real backend and the seeded database. Keep the number of
// sign-ins low: the backend allows 10 login attempts per IP every 10 minutes.

const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL ?? 'rbac_admin@rbac.local';
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD ?? 'rbac@1234';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function searchUsers(page: Page, text: string) {
  await page.getByLabel('Search').fill(text);
  await page.getByRole('button', { name: 'Apply Filters' }).click();
}

test('admin signs in against the real API and core pages load seeded data', async ({ page }) => {
  await signIn(page);

  // The seed creates at least the admin, editor and viewer accounts.
  const usersKpi = page.getByText('Total Users', { exact: true }).locator('..');
  await expect(usersKpi).toContainText(/\d+/);

  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page).toHaveURL(/\/users$/);
  await searchUsers(page, ADMIN_EMAIL);
  await expect(page.getByRole('row', { name: new RegExp(ADMIN_EMAIL) })).toBeVisible();

  await page.getByRole('link', { name: 'Roles' }).click();
  await expect(page).toHaveURL(/\/roles$/);
  for (const role of ['ADMIN', 'EDITOR', 'VIEWER']) {
    await expect(page.getByRole('cell', { name: role, exact: true })).toBeVisible();
  }

  await page.getByRole('link', { name: 'Audit Logs' }).click();
  await expect(page).toHaveURL(/\/audit-logs$/);
  // The sign-in above was written to the audit log by the backend.
  await expect(page.getByRole('row', { name: /LOGIN_SUCCESS/ }).first()).toBeVisible();
});

test('admin creates a user and permanently deletes it through the real API', async ({ page }) => {
  const email = `smoke_${Date.now()}@rbac.local`;
  const name = `Smoke ${Date.now()}`;

  await signIn(page);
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
    await createDialog.getByRole('button', { name: 'Create' }).click();

    await expect(createDialog).not.toBeVisible();
    await expect(page.getByText('User created.', { exact: true })).toBeVisible();

    // Reload so the row comes from the database, not from client state.
    await page.reload();
    await searchUsers(page, email);
    const row = page.getByRole('row', { name: new RegExp(name) });
    await expect(row).toContainText(email);
    await expect(row).toContainText('VIEWER');

    await row.getByRole('button', { name: /Action/i }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const deleteDialog = page.getByRole('alertdialog', { name: 'Delete user permanently?' });
    await deleteDialog.getByPlaceholder(email).fill(email);
    await deleteDialog.getByRole('button', { name: 'Delete permanently' }).click();
    await expect(page.getByText('User deleted permanently.', { exact: true })).toBeVisible();

    await page.reload();
    await searchUsers(page, email);
    await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0);
  } finally {
    await removeUserIfLeft(page, email);
  }
});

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
