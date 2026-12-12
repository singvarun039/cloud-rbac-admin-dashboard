# Testing Matrix

This repo uses a layered test structure so it is easy to see what is covered and where new tests should go.

## Folder layout

### Backend

- `backend/test/DB` (real Postgres, run separately with `npm run test:db`)
- `backend/test/Unit`
- `backend/test/Integration`
- `backend/test/RBAC contract`
- `backend/test/Error envelope`

### Frontend

- `frontend/test/Unit`
- `frontend/test/Component`
- `frontend/test/E2E`

## Run commands

### Backend

```bash
cd backend
npm test
```

`npm test` mocks every database call. To run the routes against a real Postgres:

```bash
docker compose up -d db   # from the repo root
cd backend
npm run test:db
```

`test:db` uses `TEST_DATABASE_URL` when set. Otherwise it builds the URL from the
repo-root `.env` (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `DB_PORT`) and uses the
database `${POSTGRES_DB}_test`, so your dev data is never touched. It creates that
database if needed, applies migrations, and truncates every table before each test.
It refuses to run against a database whose name does not end in `_test`.

### Frontend unit/component tests

```bash
cd frontend
npm test
```

### Frontend E2E tests

```bash
cd frontend
npm run test:e2e           # Chromium
npm run test:e2e:firefox   # Firefox
npm run test:e2e:all       # both, as CI runs them
```

The specs stub every API call, so they need no backend. Run `npx playwright install chromium firefox` once first. CI runs both browsers in the `frontend-e2e` job and uploads the report and traces when a run fails.

### Frontend smoke tests (real backend)

These drive the real API and database with nothing stubbed. Start and seed the stack first:

```bash
docker compose up -d --build --wait db api   # from the repo root
docker compose exec api npm run db:init
cd frontend
npm run test:e2e:smoke           # Chromium
npm run test:e2e:smoke:firefox   # same suite in Firefox
```

CI runs the Chromium suite in the `frontend-smoke` job: it starts and seeds the stack with `docker compose`, uses the compose defaults (no `.env`, no OpenAI key), and uploads the report and traces and prints the API logs when a run fails.

Set `SMOKE_API_URL` to point at another backend (default `http://localhost:4000`), and `SMOKE_ADMIN_EMAIL` / `SMOKE_ADMIN_PASSWORD` `SMOKE_VIEWER_EMAIL` / `SMOKE_VIEWER_PASSWORD` and `SMOKE_EDITOR_EMAIL` / `SMOKE_EDITOR_PASSWORD` if the seed credentials differ. The run stops at once with setup instructions if the backend is not reachable. The backend allows 10 login attempts per IP and email every 10 minutes, so the global setup signs the admin in once through the API and the admin CRUD tests reuse that session (`frontend/playwright/.auth/`, git-ignored). Only the viewer, editor and refresh/logout tests sign in through the UI, so a run spends 2 admin, 1 viewer and 1 editor sign-ins and you can run the suite about 5 times per window. Each script still runs one browser rather than both. If the limit is used up, global setup says so; wait for the window or run `docker compose restart api` to reset it.

## Current backend coverage

| Layer | File | What it covers |
| --- | --- | --- |
| Unit | `backend/test/Unit/appError-dateWindow.test.ts` | `AppError` factories and UTC date window helpers |
| Unit | `backend/test/Unit/auth-utils.test.ts` | password hashing, access/refresh JWT helpers, refresh-token hashing |
| Integration | `backend/test/Integration/hardening.test.ts` | security headers, CORS, rate limiting, permission middleware behavior |
| Integration | `backend/test/Integration/auth-flow.test.ts` | route-level auth flow for `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout` |
| RBAC contract | `backend/test/RBAC contract/rbac-utils.test.ts` | effective permission flattening and deduplication |
| Error envelope | `backend/test/Error envelope/apiResponse.test.ts` | success/error API response envelope shape |
| DB | `backend/test/DB/auth.dbtest.ts` | real login/refresh/logout: hashed session storage, rotation, single-use under concurrency, revocation |
| DB | `backend/test/DB/users.dbtest.ts` | create/list/update/deactivate/delete against Postgres: default role, unique email, session revocation, last-admin guard, cascades |
| DB | `backend/test/DB/roles.dbtest.ts` | role uniqueness, permission replacement diff and rollback, assignment, protected/assigned role deletion |
| DB | `backend/test/DB/projects-audit.dbtest.ts` | project lifecycle and foreign keys, audit-log rows and filters, dashboard KPI counts |

## Current frontend unit/component coverage

| Layer | File | What it covers |
| --- | --- | --- |
| Unit | `frontend/test/Unit/api.test.ts` | `unwrapData` envelope helper |
| Unit | `frontend/test/Unit/authHelpers.test.ts` | auth payload parsing and normalization |
| Unit | `frontend/test/Unit/tokenStore.test.ts` | token persistence and logout/refresh callbacks |
| Unit | `frontend/test/Unit/dashboardUtils.test.ts` | dashboard insight parsing |
| Unit | `frontend/test/Unit/errors.test.ts` | canceled/conflict error detection helpers |
| Unit | `frontend/test/Unit/format.test.ts` | date and label formatting helpers |
| Unit | `frontend/test/Unit/pagination.test.ts` | pagination item builder |
| Unit | `frontend/test/Unit/useAssignPermissions.test.tsx` | permission assignment hook behavior: hydrate, toggle, simulate, save, error handling |
| Error envelope | `frontend/test/Error envelope/client.test.ts` | frontend API error message extraction |
| Component | `frontend/test/Component/Login.test.tsx` | login validation, success flow, server error display |
| Component | `frontend/test/Component/PermissionCatalog.test.tsx` | permission catalog rendering and action callbacks |

## Current frontend E2E coverage

| Role / theme | File | What it covers |
| --- | --- | --- |
| Admin | `frontend/test/E2E/login-admin-flow.spec.ts` | login to dashboard shell |
| Admin | `frontend/test/E2E/logout-flow.spec.ts` | logout from the user menu |
| Admin | `frontend/test/E2E/invalid-login.spec.ts` | invalid login error flow |
| Admin | `frontend/test/E2E/roles-permission-flow.spec.ts` | roles page permission assignment with simulation and save; permission removal; a failed simulation shows the error, does not block saving, and recovers |
| Admin | `frontend/test/E2E/users-filter-view-flow.spec.ts` | users page filter + detail sheet flow |
| Admin | `frontend/test/E2E/projects-page.spec.ts` | projects page listing flow |
| Admin | `frontend/test/E2E/users-crud-flow.spec.ts` | create (with validation), edit, role change (unchanged role not sent), type-to-confirm delete, no self-delete |
| Admin | `frontend/test/E2E/users-write-errors.spec.ts` | server rejections of create and edit (400 validation issue, 422 rule, 409 duplicate email) shown inside the dialog with the form kept for a retry |
| Admin | `frontend/test/E2E/roles-crud-flow.spec.ts` | create with duplicate conflict, rename, type-to-confirm delete, system roles protected |
| Admin | `frontend/test/E2E/audit-logs-flow.spec.ts` | audit log action filter and detail sheet |
| Admin | `frontend/test/E2E/dashboard-data.spec.ts` | KPI totals, recent activity, summary error and retry; audit trend chart, empty and unavailable states |
| Admin | `frontend/test/E2E/dashboard-ai.spec.ts` | AI assistant question, starter prompts, clear, short-question and backend errors; audit insights parsing and failed refresh |
| Admin | `frontend/test/E2E/roles-recommendations.spec.ts` | AI role recommendations drawer: lazy load, cached reopen, refresh, error and recovery |
| Admin | `frontend/test/E2E/users-pagination.spec.ts` | next, numbered and previous page links; page number sent to the API |
| Accessibility | `frontend/test/E2E/accessibility.spec.ts` | axe WCAG 2.1 A/AA scan of sign-in, dashboard, users, roles, projects and audit logs, and of each create, edit, view, assign and delete dialog or sheet |
| Mobile | `frontend/test/E2E/mobile-navigation.spec.ts` | at phone width the sidebar becomes a drawer that opens, navigates to every page, closes after navigation and from its close button |
| Routing | `frontend/test/E2E/route-redirects.spec.ts` | return to the requested page after login; unknown routes redirect to the dashboard |
| Session | `frontend/test/E2E/session-expiry.spec.ts` | token refresh and retry; sign-out when the refresh token is rejected |
| Smoke (real API) | `frontend/test/Smoke/smoke.spec.ts` | real sign-in, seeded users/roles/projects/audit rows (archived projects hidden), create, edit and permanently delete a user, and find all three writes in the audit log; create a role, grant it a permission, confirm it after a reload and delete it; viewer gets 403 from the real API on create, edit and delete; editor can edit a user (change stored, then reverted) but gets 403 on user create/delete and role create/delete; an invalid access token is refreshed by the real API, the used refresh token is refused, and logout revokes the session |
| Editor | `frontend/test/E2E/editor-roles-read-only.spec.ts` | roles page read-only behavior for editor |
| Editor | `frontend/test/E2E/editor-users-access.spec.ts` | users page: can edit, cannot create, deactivate or delete |
| Editor | `frontend/test/E2E/editor-projects-audit-access.spec.ts` | full navigation; projects page and audit log details open without a forbidden state |
| Viewer | `frontend/test/E2E/viewer-access-limited.spec.ts` | blocked route / forbidden experience |
| Viewer | `frontend/test/E2E/viewer-users-read-only.spec.ts` | users page read-only behavior for viewer |

## Role matrix covered in browser tests

| Role | Covered browser behaviors |
| --- | --- |
| Admin | login, logout, invalid login handling, session expiry, dashboard data and AI cards, users and roles CRUD, roles permission changes, AI role recommendations, users filter/view, audit logs, projects page |
| Editor | full navigation, roles page read-only access, users edit-only access, projects and audit logs access |
| Viewer | limited nav visibility, forbidden route state, users page read-only behavior |

## Gaps worth adding next

- backend integration coverage for users/roles/projects routes beyond auth and hardening
- frontend component coverage for users/roles/project tables and dialogs
- backend `RBAC contract` tests mapped per protected route
- E2E flows for project/archive interactions once those behaviors are fully enabled
- running the mocked E2E suite and the smoke suite in CI

## Notes

- Frontend E2E tests in `test/E2E` use mocked `/api/*` responses in Playwright for deterministic browser coverage.
- This keeps the suite fast and stable while still exercising the real React app and routing behavior.
- The smoke suite in `test/Smoke` (`playwright.smoke.config.ts`) is the second layer against the live backend and database. It catches API contract drift that the mocked suite cannot. It cleans up the user and role it creates, even when a step fails.
