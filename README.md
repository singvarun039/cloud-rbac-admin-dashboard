# Cloud RBAC Admin Dashboard

A full-stack Role-Based Access Control (RBAC) admin dashboard. Users, roles, and permissions are fully manageable through a React UI backed by a Node.js/TypeScript API and PostgreSQL — deployed on AWS EC2 + RDS via Terraform.

## Features

- **Users**: search and status filters, create (with a role or the default `USER` role), edit, deactivate, and type-the-email-to-confirm permanent delete.
- **Roles**: create, rename, delete custom roles (system roles `ADMIN`, `EDITOR`, `USER` and `VIEWER` are protected), and edit a role's permissions with a pre-save impact simulation.
- **Projects**: search, owner and "include archived" filters; create and edit (name and owner); archive. Active project names are unique, ignoring case; archiving frees the name.
- **Audit logs**: every login and write is recorded. Filter by action, actor, date range (your local calendar days), request ID and entity. The stat cards count the whole filtered result set (`GET /api/audit-logs/summary`), not just the current page.
- **Dashboard**: KPI counts, a 14-day audit trend chart and recent activity, each shown only to users allowed to read that data.
- **Safety rules**: you cannot deactivate or delete yourself, the last active `ADMIN` cannot be removed or demoted, and roles still assigned to users cannot be deleted.

## AI

This project now includes a first AI integration:

- dashboard-level RBAC assistant for authenticated users
- dashboard-level audit anomaly insights for users with `audit.read`
- roles-page AI recommendations grounded in the current role matrix
- pre-save policy simulation for role permission changes
- AI usage audit logging, route rate limits, and visible data-source attribution
- backend OpenAI Responses API route at `/api/ai/assistant`
- backend OpenAI Responses API route at `/api/ai/audit-insights`
- backend OpenAI Responses API route at `/api/ai/role-recommendations`
- backend OpenAI Responses API route at `/api/ai/policy-simulation`
- environment-based configuration with `OPENAI_API_KEY` and `OPENAI_MODEL`

Setup:

- copy `.env.example` values into your local `.env`
- set `OPENAI_API_KEY`
- optionally change `OPENAI_MODEL` from the default `gpt-5.4-nano`

Without a key, the assistant, audit insights and role recommendations return `503 AI_NOT_CONFIGURED`, and policy simulation still works with a built-in (non-AI) summary. The AI only ever receives data the signed-in user is already allowed to read.

Monorepo:

- `backend/` — Node.js + Express API (Prisma + PostgreSQL)
- `frontend/` — React + Vite SPA
- `infra/terraform/` — AWS EC2 + RDS provisioning via Terraform
- `TESTING.md` — test folder layout, run commands, and current coverage matrix

---

## Architecture

### System Diagram

```
                        ┌──────────────┐
                        │   Browser    │
                        └──────┬───────┘
                               │ HTTP :80
                               ▼
              ┌────────────────────────────────┐
              │          EC2 Instance           │
              │                                 │
              │  ┌──────────────────────────┐   │
              │  │     nginx  (port 80)     │   │
              │  │                          │   │
              │  │  GET /       → SPA dist  │   │
              │  │  /api/*      → api:4000  │   │
              │  └────────────┬─────────────┘   │
              │               │ Docker network   │
              │  ┌────────────▼─────────────┐   │
              │  │   Express API (port 4000) │   │
              │  │                           │   │
              │  │  auth · users · roles     │   │
              │  │  permissions · projects   │   │
              │  │  audit logs               │   │
              │  │                           │   │
              │  │  Pino JSON → stdout       │   │
              │  │  Helmet security headers  │   │
              │  │  Rate limiting (express-  │   │
              │  │    rate-limit)            │   │
              │  └────────────┬──────────────┘  │
              └───────────────┼─────────────────┘
                              │ VPC private link
                              │ SG: EC2 → port 5432 only
                              ▼
              ┌────────────────────────────────┐
              │  AWS RDS PostgreSQL 16          │
              │  (publicly_accessible = false)  │
              └────────────────────────────────┘
```

### Key Components

| Layer    | Technology                                       | Notes                                                          |
| -------- | ------------------------------------------------ | -------------------------------------------------------------- |
| Frontend | React + Vite + Tailwind CSS + shadcn/ui          | SPA, React Router, responsive UI, same-origin API via nginx    |
| API      | Node.js + Express + TypeScript                   | Pino structured JSON logs, Helmet, rate limiting, CORS         |
| ORM      | Prisma + PostgreSQL                              | Typed schema, incremental migrations                           |
| Auth     | JWT access + refresh tokens, refresh tokens stored as HMAC-SHA256 hashes | Rotation on every refresh, DB-backed sessions, permissions re-read on every request |
| Infra    | Terraform + AWS EC2 + RDS                        | One `terraform apply` bootstraps the full stack                |
| Proxy    | nginx                                            | Serves compiled SPA, reverse proxies `/api/*` to API container |

---

## Auth Flow

```
POST /api/auth/login
  ← { email, password }
  → verify password (bcrypt compare); inactive users are refused
  → issue access token  (JWT { sub }, 15 min TTL, JWT_ACCESS_SECRET)
  → issue refresh token (JWT { sub, jti, typ: "refresh" }, 7 day TTL, JWT_REFRESH_SECRET)
  → store only HMAC-SHA256(refresh token) in the sessions table (REFRESH_TOKEN_HASH_SECRET)
  → return { accessToken, refreshToken, user }

Every authenticated request:
  Authorization: Bearer <accessToken>
  → middleware verifies the JWT signature + expiry
  → loads the user, their roles and permissions from the database (one query)
  → inactive users get 401
  → req.user = { id, email, name, permissions }
  → requirePermission("resource.action") checks the permission set (any one of a list passes)

POST /api/auth/refresh
  ← { refreshToken }
  → verify the JWT, then look up the session by its hash
  → refuse if revoked, expired, owned by another user, or the user is inactive
  → in one transaction: revoke the old session (only if still unrevoked, so a token
    works once even under concurrent requests), create a new session,
    set old session.replacedBySessionId = new session ID  (rotation trail)
  → return { accessToken, refreshToken }

POST /api/auth/logout
  → set session.revokedAt = now() (always answers success, so it never reveals whether a session existed)
  → client discards both tokens
```

**Security properties:**

- Refresh tokens are stored only as HMAC hashes — plaintext never persists in the DB
- Each refresh rotates the token, and a used token is refused (single-use, also under concurrency)
- Logout is server-side — the session is revoked immediately in the DB
- Permissions are re-read on every request, so role changes and deactivation take effect at once, even for access tokens already issued
- Deactivating a user also revokes all of their sessions
- Login (10 per 10 min per IP + email), refresh (30 per 10 min per IP) and AI routes (20 per 5 min per user) are rate-limited

---

## RBAC Model

```
User ──< UserRole >── Role ──< RolePermission >── Permission
```

Permissions are flat string keys (e.g. `users.read`, `projects.write`). The API middleware checks `req.user.permissions` — a set derived from all roles the user holds.

**Built-in role matrix:**

| Permission         | ADMIN | EDITOR | VIEWER |
| ------------------ | :---: | :----: | :----: |
| `users.read`       |  ✅   |   ✅   |   ✅   |
| `users.write`      |  ✅   |   ❌   |   ❌   |
| `users.edit`       |  ✅   |   ✅   |   ❌   |
| `roles.read`       |  ✅   |   ✅   |   ✅   |
| `roles.write`      |  ✅   |   ❌   |   ❌   |
| `roles.edit`       |  ✅   |   ❌   |   ❌   |
| `permissions.read` |  ✅   |   ✅   |   ✅   |
| `projects.read`    |  ✅   |   ✅   |   ✅   |
| `projects.write`   |  ✅   |   ❌   |   ❌   |
| `projects.edit`    |  ✅   |   ✅   |   ❌   |
| `audit.read`       |  ✅   |   ✅   |   ✅   |

A user can hold multiple roles; permissions are the union of all assigned roles.

A fourth system role, `USER` (`users.read`, `projects.read`, `audit.read`), is created automatically the first time a user is created without a role, and is assigned as the default. Assigning a role through **Edit user** replaces the user's roles; `POST /api/roles/assign` adds one.

---

## Trade-offs

| Decision                                  | Trade-off                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Flat permissions** (not hierarchical)   | Simple to reason about, easy to audit. No wildcard inheritance complexity. Scales to hundreds of keys before needing a tree model.                                  |
| **DB-backed sessions** + short-lived JWTs | Enables server-side revocation (logout works immediately). Cost: one DB read per `/refresh`. Pure stateless JWTs would remove that cost but make logout unreliable. |
| **Permissions re-read on every request**  | One DB query per API call, in exchange for role changes and deactivation applying immediately. Logout revokes the refresh token; an issued access token stays valid until its 15-minute expiry. |
| **Refresh token rotation** on every use   | Stolen token reuse is detectable via `replacedBySessionId` chain. Extra complexity vs a simple sliding expiry window.                                               |
| **Single EC2 + single RDS, no HA**        | Right-sized for a portfolio project. The path to production HA is: EC2 → ASG behind ALB, RDS → Multi-AZ, with minimal Terraform changes.                            |
| **CI but no CD**                          | GitHub Actions runs lint, tests, builds, browser tests and a real-stack smoke test (see [CI](#ci)). Deployment is still `terraform apply`, whose user_data bootstraps the stack on the instance's first boot. |

---

## Prerequisites

- Docker Desktop (Docker Compose v2)
- Node.js 24, only to run the tests or either app outside Docker

## Run (Dev)

1. Create a `.env` from the example:

- Copy `.env.example` → `.env`

2. Start everything:

- Preferred (deterministic):
  - `docker compose up -d --build --wait`

- If your Docker Compose doesn't support `--wait`:
  - `docker compose up -d --build`
  - `docker compose ps`
  - Retry curls until `api` is Up and (if shown) Healthy

3. Initialize the database (first run / after `down -v`):
   - `docker compose exec api npm run db:init`

   This runs migrations and seeds initial data for local development.

## Verify (Dev)

### Endpoints

- `curl http://localhost:4000/api/health`
- `curl http://localhost:5173/api/health`

### Login (API)

- `curl -i -sS -X POST http://localhost:4000/api/auth/login \
-H "Content-Type: application/json" \
-d '{"email":"rbac_admin@rbac.local","password":"rbac@1234"}'`

### Demo credentials (seeded)

| Role   | Email                    | Password    |
| ------ | ------------------------ | ----------- |
| Admin  | `rbac_admin@rbac.local`  | `rbac@1234` |
| Editor | `rbac_editor@rbac.local` | `rbac@1234` |
| Viewer | `rbac_viewer@rbac.local` | `rbac@1234` |

These are the seed defaults, for local development only. Override them with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`, `SEED_EDITOR_*` and `SEED_VIEWER_*` before seeding anything reachable from the internet: the Terraform deployment does this for you, generating random passwords on first boot (see `infra/terraform/README.md`).

### Hot reload (Windows)

File watching over bind mounts can be flaky on Windows. Polling is supported but **disabled by default**.

1. Start with polling enabled:
   - `CHOKIDAR_USEPOLLING=true docker compose up -d --build --wait`

   - (Alternative) `WATCHPACK_POLLING=true docker compose up -d --build --wait`

2. In another terminal, touch files on the host (this is the real signal path we care about):
   - API reload: `touch backend/src/routes/health.ts` then `docker compose logs -f --tail=50 api`
   - Web reload: `touch frontend/src/App.tsx` then `docker compose logs -f --tail=50 web`

If you need observable Vite HMR debug output in logs (without adding custom app logging), run:

    - `CHOKIDAR_USEPOLLING=true DEBUG=vite:hmr docker compose up -d --build --wait`

## Stop

- `docker compose down`

## Reset DB

This removes the Postgres volume (data loss):

- `docker compose down -v`

## URLs

- Web: http://localhost:${WEB_PORT:-5173}
- API: http://localhost:${API_PORT:-4000}

## DB access (local dev)

Postgres is **not** an HTTP service, so opening `http://localhost:5432` in a browser will fail.

Connect using `psql` or a GUI (pgAdmin/DBeaver) with:

- Host: `localhost`
- Port: `5432`
- Database: `POSTGRES_DB` (default `crbad`)
- User: `POSTGRES_USER` (default `postgres`)
- Password: `POSTGRES_PASSWORD` (default `postgres`)

## Troubleshooting

- **Port conflicts**: change `API_PORT`, `WEB_PORT`, or the `5432:5432` mapping in `docker-compose.yml`.
- **Login returns `DB_NOT_READY`**: run `docker compose exec api npm run db:init`.
- **Windows file watching**: if hot reload doesn't trigger on bind mounts, rerun with polling:
  - `CHOKIDAR_USEPOLLING=true docker compose up -d --build --wait`
- **Rebuild images**: `docker compose build --no-cache` then `docker compose up`.
- **API doesn't pick up a code change** (common on Windows, where file watching is off by default): `docker compose restart api`. This also resets the in-memory login rate limit.
- **Login returns `429 RATE_LIMITED`**: 10 sign-ins per IP and email per 10 minutes. Wait, or run `docker compose restart api`.

## Tests

Full details are in `TESTING.md`. In short:

```bash
cd backend  && npm test                 # API tests, database mocked
cd backend  && npm run test:db          # against a real Postgres (*_test database); needs `docker compose up -d db`
cd frontend && npm test                 # Vitest unit and component tests
cd frontend && npm run test:e2e         # Playwright in Chromium, API stubbed (test:e2e:all for Chromium + Firefox)
cd frontend && npm run test:e2e:smoke   # Playwright against the real API and database; needs the stack running and seeded
```

If your backend has an `OPENAI_API_KEY`, run the smoke suite with `SMOKE_AI_CONFIGURED=1`; otherwise its AI test expects `503 AI_NOT_CONFIGURED`.

## CI

`.github/workflows/ci.yml` runs on pushes to `main`, `develop` and `release` and on every pull request:

| Job | What it runs |
| --- | --- |
| `frontend` | lint, format check, Vitest, build |
| `frontend-e2e` | Playwright in Chromium and Firefox, API stubbed |
| `frontend-smoke` | starts and seeds `db` + `api` with Docker Compose, then Playwright smoke in Chromium |
| `backend` | format check, build, mocked API tests |
| `backend-db` | real-database tests against a Postgres 16 service |

## Production images

- Web production stage uses **nginx** to serve the Vite `dist/` folder (see `frontend/Dockerfile` + `frontend/nginx.conf`).

## AWS deploy (Terraform)

See `infra/terraform/README.md` for the full Terraform deployment guide.

---

## Code formatting

Each workspace has its own Prettier config and `format` script. Run from the relevant folder:

```bash
# Frontend
cd frontend
npm run format        # write
npm run format:check  # check only

# Backend
cd backend
npm run format        # write
npm run format:check  # check only
```

Config lives in `frontend/.prettierrc` and `backend/.prettierrc`. Ignore rules are in the matching `.prettierignore` files.
