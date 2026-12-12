# Backend (API)

Node.js 24 + Express 5 + TypeScript API, with Prisma 7 on PostgreSQL 16. Source of truth for backend code lives here.

## Local development

Preferred dev workflow is Docker Compose from the repo root:

- See `../README.md`

To run the API outside Docker, create `backend/.env` (the API and the Prisma CLI read `.env` from the current folder, not the repo root). Point `DATABASE_URL` at a reachable Postgres, for example the Compose database on its host port:

```bash
# backend/.env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/crbad?schema=public
```

Then:

```bash
npm install
npm run db:init   # migrations + seed, first run only
npm run dev       # http://localhost:4000/api/health
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | start with `node --watch` (ts-node, no type check) |
| `npm run build` / `npm start` | `prisma generate` + `tsc`, then run `dist/index.js` |
| `npm test` | API tests with every database call mocked (Supertest + `node:test`) |
| `npm run test:db` | the same app against a real Postgres (see below) |
| `npm run db:init` | `db:deploy` + `db:seed` |
| `npm run db:deploy` | `prisma migrate deploy` |
| `npm run db:seed` | run `prisma/seed.ts` |
| `npm run migrate` / `npm run seed` | aliases used by the EC2 bootstrap |
| `npm run prisma:migrate` | create a new migration in development (`prisma migrate dev`) |
| `npm run prisma:studio` | open Prisma Studio |
| `npm run format` / `npm run format:check` | Prettier on `src/` and `prisma/` |

## Tests

```bash
npm test                    # mocked database: Unit, Integration, RBAC contract, Error envelope
docker compose up -d db     # from the repo root
npm run test:db             # real Postgres
```

`test:db` uses `TEST_DATABASE_URL` when set. Otherwise it builds the URL from the repo-root `.env` (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `DB_PORT`) and uses the database `${POSTGRES_DB}_test`, so your dev data is never touched. It creates that database, applies migrations and truncates every table before each test, and refuses to run against a database whose name doesn't end in `_test`.

To see coverage for the mocked suite (Node 24 built-in):

```bash
node --test --experimental-test-coverage --test-coverage-include="src/**/*.ts" \
  -r ts-node/register -r ./test/setup-env.ts "test/**/*.test.ts"
```

The test layout and what each file covers are listed in `../TESTING.md`.

## Code layout

```
src/
  app.ts                 Express app: request id, logging, helmet, CORS, routes, 404, error handler
  index.ts               starts the server
  config/env.ts          validates the environment on startup (exits with a readable message)
  db/prisma.ts           Prisma client on a pg Pool (SSL handling for RDS)
  middlewares/           authenticate, requirePermission, validate (Zod), errorHandler, requestId, requestLogger
  modules/               one folder per area: auth, users, roles, permissions, projects, auditLogs, dashboard, ai
  services/              audit logging, dashboard summary, AI features (assistant, audit insights,
                         role recommendations, policy simulation)
  validation/            Zod schemas for every body and query
  utils/                 JWT, passwords, refresh-token hashing, RBAC helpers, response envelope
prisma/
  schema.prisma          data model
  migrations/            SQL migrations (one partial index lives only here, see the note on Project)
  seed.ts                permissions, ADMIN/EDITOR/VIEWER roles, demo users and projects
```

## API

Every response uses one envelope and carries an `X-Request-Id` header:

```json
{ "ok": true,  "data": { ... }, "requestId": "..." }
{ "ok": false, "error": { "code": "VALIDATION_ERROR", "message": "...", "details": { ... } }, "requestId": "..." }
```

All routes except health and login/refresh/logout need `Authorization: Bearer <accessToken>`. A list of permissions means any one of them is enough.

| Route | Permission | Notes |
| --- | --- | --- |
| `GET /api/health` | public | |
| `POST /api/auth/login`, `/refresh`, `/logout` | public | login and refresh are rate-limited |
| `GET /api/auth/me` | signed in | user and effective permissions |
| `GET /api/users` | `users.read` | `page`, `limit` (≤ 100), `search`, `status` |
| `POST /api/users` | `users.write` | optional `roleId`, otherwise the default `USER` role |
| `PATCH /api/users/:id` | `users.write`, `users.edit` | a `roleId` replaces all of the user's roles; `status: INACTIVE` revokes sessions |
| `DELETE /api/users/:id` | `users.write` | deactivate and revoke all sessions |
| `DELETE /api/users/:id/permanent` | `users.write` | hard delete; audit rows are kept |
| `GET /api/roles` | `roles.read` | with permissions |
| `POST /api/roles` | `roles.write` | name is uppercased |
| `PATCH /api/roles/:id` | `roles.write`, `roles.edit` | |
| `POST /api/roles/assign` | `roles.write` | adds a role to a user |
| `POST /api/roles/:id/permissions`, `PUT /api/roles/:roleId/permissions` | `roles.write`, `roles.edit` | replace by `permissionKeys` or `permissionIds` (exactly one) |
| `DELETE /api/roles/:id/permanent` | `roles.write` | not for system roles or roles still assigned |
| `GET /api/permissions` | `permissions.read` | |
| `GET /api/projects` | `projects.read` | `search`, `ownerId`, `includeArchived` |
| `POST /api/projects` | `projects.write` | `name`, optional `ownerId`; 409 on an active name clash (ignoring case) |
| `PATCH /api/projects/:id` | `projects.write`, `projects.edit` | `name` and/or `ownerId` (`null` clears it); archived projects return 404 |
| `DELETE /api/projects/:id` | `projects.write` | archives |
| `GET /api/audit-logs` | `audit.read` | filters: `action`, `actorUserId`, `actorEmail`, `entityType`, `entityId`, `requestId`, `dateFrom`, `dateTo` |
| `GET /api/audit-logs/summary` | `audit.read` | same filters; `{ total, last24h, failures }` for the whole filtered set |
| `GET /api/dashboard/summary` | any of `users.read`, `roles.read`, `projects.read`, `audit.read` | sections the caller can't read come back `null` / empty |
| `POST /api/ai/assistant` | signed in | AI rate limit |
| `GET /api/ai/audit-insights` | `audit.read` | |
| `GET /api/ai/role-recommendations` | `roles.read` | audit signals only with `audit.read` |
| `POST /api/ai/policy-simulation` | `roles.write`, `roles.edit` | works without an OpenAI key |

Audit date filters: a date-only value (`2026-04-10`) covers that whole **UTC** day; an ISO instant (`2026-04-09T18:30:00.000Z`) is used as an inclusive bound. The frontend sends instants, so a picked day means the user's local day.

## Environment

The API validates these on startup. In production it refuses to start with missing or placeholder JWT secrets, or without `FRONTEND_ORIGIN`.

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | required | runtime connection; must not contain `sslmode` (SSL is set in code) |
| `PRISMA_DATABASE_URL` | `DATABASE_URL` | Prisma CLI only; may include `sslmode=require` |
| `PORT` / `API_PORT` | `4000` | `API_PORT` wins if both are set |
| `NODE_ENV` | `development` | |
| `FRONTEND_ORIGIN` | | CORS allowlist, comma-separated; `http://localhost:5173` is added outside production |
| `TRUST_PROXY` | `false` | set `true` behind nginx so rate limits see the client IP |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `REFRESH_TOKEN_HASH_SECRET` | dev placeholders | required in production; use three different values |
| `ACCESS_TOKEN_TTL` / `REFRESH_TOKEN_TTL` | `15m` / `7d` | |
| `AUTH_LOGIN_RATE_LIMIT_WINDOW_MS` / `_MAX` | 10 min / 10 | per IP + email |
| `AUTH_REFRESH_RATE_LIMIT_WINDOW_MS` / `_MAX` | 10 min / 30 | per IP |
| `AI_RATE_LIMIT_WINDOW_MS` / `AI_RATE_LIMIT_MAX` | 5 min / 20 | per user |
| `OPENAI_API_KEY`, `OPENAI_MODEL`, `OPENAI_API_BASE_URL` | none, `gpt-5.4-nano`, OpenAI | AI features return 503 without a key |
| `LOG_LEVEL` | `info` | Pino |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`, `SEED_EDITOR_*`, `SEED_VIEWER_*` | demo accounts, password `rbac@1234` | read by the seed only; always set them for a deployment reachable from the internet |

## AWS deploy (Terraform)

See `infra/terraform/README.md` for the Terraform deployment.

### What gets deployed

Terraform provisions an EC2 instance and (optionally) an RDS Postgres database, then uses EC2 `user_data` (on the instance's first boot) to:

- Install Docker + Compose
- Clone this repository into `/opt/app`
- Generate `/opt/app/.env.prod` (contains the backend runtime env vars)
- Run Prisma migrations and seed once
- Start the production Docker Compose stack (`docker-compose.prod.yml`)

In production, the API container is not exposed directly to the internet. Instead, the nginx container publishes port 80 and reverse-proxies `/api/*` to the API container internally.

### Database + Prisma (RDS)

- The API connects to RDS using `DATABASE_URL` written into `/opt/app/.env.prod`; the Prisma CLI uses `PRISMA_DATABASE_URL` (with `sslmode=require`).
- Migrations run via `prisma migrate deploy`.
- Seeding runs once and drops a marker file at `/opt/app/.seeded` to prevent reseeding.

Important detail: migrations/seed are executed in a temporary “migrator” container built from the backend Dockerfile `dev` target so the Prisma tooling is available even though the production runtime image prunes devDependencies.

### Runtime environment

Terraform’s `user_data` writes the production env file used by Docker Compose:

- `NODE_ENV=production`, `TRUST_PROXY=true`
- `DATABASE_URL` (no `sslmode`) and `PRISMA_DATABASE_URL` (with `sslmode=require`)
- `FRONTEND_ORIGIN` (origin allowlist)
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` and `REFRESH_TOKEN_HASH_SECRET`, all derived from the single `jwt_secret` Terraform variable

It also writes `JWT_SECRET` and `CORS_ORIGIN`, which the backend does not read. It does not set the `SEED_*` variables, so the first-boot seed uses the demo passwords unless you add them.

If you update Terraform variables that affect `/opt/app/.env.prod`, restart the running containers so the new env takes effect.

### Verify + troubleshoot (AWS)

From your laptop (via the nginx reverse proxy):

```bash
curl -i http://<ec2-public-ip>/api/health
```

On the EC2 instance:

```bash
sudo tail -n 200 /var/log/cloud-init-output.log
sudo tail -n 200 /var/log/app-userdata.log

cd /opt/app
sudo docker compose -f docker-compose.prod.yml ps
sudo docker compose -f docker-compose.prod.yml logs --tail=200 api
```
