# Frontend (Web)

React 19 (Vite 8) admin UI for the RBAC API, styled with Tailwind CSS 4 and shadcn/ui-style components on Radix.

## Local development

The preferred dev workflow (Postgres + API + Web) is via Docker Compose from the repo root:

- See `../README.md`

If you want to run the frontend outside Docker, it’s a standard Vite app (Node.js 24):

```bash
npm install
npm run dev      # http://localhost:5173
```

The dev server proxies `/api` to `VITE_PROXY_TARGET` (default `http://localhost:4000`), so with the API running locally no extra config is needed. Set `VITE_API_BASE_URL` only if the browser should call the API on another origin directly; the API's `FRONTEND_ORIGIN` must then allow this app's origin.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Vite dev server |
| `npm run build` | type-check (`tsc -b`, including the tests) and build to `dist/` |
| `npm run preview` | serve the built `dist/` |
| `npm run lint` | ESLint |
| `npm run format` / `npm run format:check` | Prettier on `src/` |
| `npm test` | Vitest unit and component tests |
| `npm run test:e2e` | Playwright in Chromium, API stubbed |
| `npm run test:e2e:firefox` / `npm run test:e2e:all` | the same in Firefox / in both (as CI does) |
| `npm run test:e2e:smoke` | Playwright against the real API and database (Chromium) |
| `npm run test:e2e:smoke:firefox` | the smoke suite in Firefox |

## Tests

- **`test/Unit`, `test/Component`** (Vitest + Testing Library, jsdom): page hooks, the auth provider, the axios client and its token refresh, API helpers, tables and dialogs.
- **`test/E2E`** (Playwright): the real app in a browser with every `/api/*` call stubbed (`test/E2E/support/stubs.ts`), so no backend is needed. Covers admin, editor and viewer flows, error and empty states, session expiry, mobile navigation, and an axe WCAG 2.1 A/AA scan of every page and dialog. Run `npx playwright install chromium firefox` once first.
- **`test/Smoke`** (Playwright): nothing stubbed. Start and seed the stack first (`docker compose up -d --build --wait db api` and `docker compose exec api npm run db:init` from the repo root). The admin signs in once in global setup and the session is reused, because the backend allows 10 sign-ins per IP and email per 10 minutes; a run uses about 4. Set `SMOKE_API_URL` for another backend, `SMOKE_*_EMAIL` / `SMOKE_*_PASSWORD` if the seed accounts differ, and `SMOKE_AI_CONFIGURED=1` if the backend has an OpenAI key. Each run leaves one or two archived "Smoke …" projects behind, since the backend archives projects instead of deleting them.

More detail and the coverage matrix are in `../TESTING.md`.

## Code layout (quick map)

- `src/pages/` — route pages (Dashboard, Users, Roles, Projects, Audit Logs). Each page keeps its state and data loading in a `use<Page>Page` hook; the components only render.
- `src/routes/` — app router (pages are lazy-loaded)
- `src/api/` — API client wrappers; `client.ts` adds the token and refreshes it once on a 401
- `src/auth/` — auth context, boot-time session restore, token storage
- `src/components/` — shared UI: layout, route guards, dialogs, tables, pagination, `ui/` primitives

## What each permission unlocks

The UI hides or disables what the signed-in user can't do; the API enforces the same rules.

| Page | Read | Write actions |
| --- | --- | --- |
| Dashboard | any signed-in user (each card needs its own read permission) | AI assistant for everyone; audit insights need `audit.read` |
| Users | `users.read` | Create, Deactivate, Delete: `users.write`. Edit: `users.write` or `users.edit` |
| Roles | `roles.read` | Create, Delete: `roles.write`. Edit, Assign permissions: `roles.write` or `roles.edit` (the permission list also needs `permissions.read`) |
| Projects | `projects.read` | Create, Archive: `projects.write`. Edit: `projects.write` or `projects.edit`. Owner emails and the owner picker need `users.read` |
| Audit logs | `audit.read` | read-only |

Behaviour worth knowing:

- **Projects**: archived projects are hidden unless "Include archived" is applied, and have no actions. Names must be unique among active projects, ignoring case; a clash is shown in the dialog.
- **Audit logs**: filters are sent when you press Apply. A picked date range means your **local** calendar days (sent to the API as UTC instants). The "Total Events", "Last 24h" and "Failures" cards count the whole filtered result set, not just the page.
- **Session**: tokens are kept in `localStorage`. An expired access token is refreshed once and the request retried; if the refresh fails you're signed out.

## AWS deploy (Terraform)

See `infra/terraform/README.md` for the Terraform deployment.

### What gets deployed

In the AWS/Terraform deployment, the frontend is served by nginx (not the Vite dev server):

- Builds the production image from `frontend/Dockerfile`
- Serves the compiled SPA (`dist/`) on port 80
- Proxies `/api/*` to the backend container

Browser behavior:

- Use `http://<ec2-public-ip>/` as the single entrypoint.
- Call the API via same-origin paths like `GET /api/health`.

### Troubleshooting (AWS)

On the EC2 instance:

```bash
cd /opt/app
sudo docker compose -f docker-compose.prod.yml ps
sudo docker compose -f docker-compose.prod.yml logs --tail=200 nginx
curl -fsS http://127.0.0.1/api/health
```
