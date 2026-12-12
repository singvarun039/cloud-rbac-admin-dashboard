import fs from 'node:fs/promises';
import path from 'node:path';
import { API_URL, BASE_URL } from '../../playwright.smoke.config';
import { ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_STORAGE_STATE } from './credentials';

// Fails fast with a clear message when the backend is not running, instead of
// letting every test time out on the login form.
async function checkBackend() {
  try {
    const res = await fetch(`${API_URL}/api/health`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`health check returned ${res.status}`);
  } catch (err) {
    throw new Error(
      `Smoke tests need the real backend at ${API_URL} (${String(err)}).\n` +
        'From the repo root run:\n' +
        '  docker compose up -d --build --wait db api\n' +
        '  docker compose exec api npm run db:init\n' +
        'or set SMOKE_API_URL to a running backend.',
      { cause: err }
    );
  }
}

// Signs the admin in once through the real API and stores the tokens the way the
// app keeps them (localStorage), as a Playwright storage state for the admin tests.
async function saveAdminSession() {
  const res = await fetch(`${API_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 429) {
    throw new Error(
      'The backend login rate limit is used up for the smoke admin (10 sign-ins per 10 minutes).\n' +
        'Wait for the window to pass, or restart the api container to reset it: docker compose restart api'
    );
  }
  const body = (await res.json().catch(() => null)) as {
    data?: { accessToken?: string; refreshToken?: string };
  } | null;
  const { accessToken, refreshToken } = body?.data ?? {};
  if (!res.ok || !accessToken || !refreshToken) {
    throw new Error(`Admin sign-in for the smoke tests failed with ${res.status}.`);
  }

  await fs.mkdir(path.dirname(ADMIN_STORAGE_STATE), { recursive: true });
  await fs.writeFile(
    ADMIN_STORAGE_STATE,
    JSON.stringify({
      cookies: [],
      origins: [
        {
          origin: new URL(BASE_URL).origin,
          localStorage: [
            { name: 'accessToken', value: accessToken },
            { name: 'refreshToken', value: refreshToken },
          ],
        },
      ],
    })
  );
}

export default async function globalSetup() {
  await checkBackend();
  await saveAdminSession();
}
