import { API_URL } from '../../playwright.smoke.config';

// Fails fast with a clear message when the backend is not running, instead of
// letting every test time out on the login form.
export default async function globalSetup() {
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
