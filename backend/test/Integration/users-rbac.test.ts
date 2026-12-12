import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import type { Express } from 'express';
import { authAs, restorePrismaStubs, stubPrisma, stubTransaction } from '../helpers/rbacTestUtils';

let app: Express;

test.before(async () => {
  const mod = await import('../../src/app');
  app = mod.createApp();
});

test.afterEach(() => {
  restorePrismaStubs();
});

// --- authentication -------------------------------------------------------

test('users rbac: GET /api/users without a token returns 401', async () => {
  const res = await request(app).get('/api/users');

  assert.equal(res.status, 401);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
  assert.equal(typeof res.body.requestId, 'string');
});

test('users rbac: GET /api/users with a malformed token returns 401', async () => {
  const res = await request(app).get('/api/users').set('Authorization', 'Bearer not-a-jwt');

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('users rbac: GET /api/users for an inactive user returns 401', async () => {
  const token = authAs(['users.read'], { isActive: false });

  const res = await request(app).get('/api/users').set('Authorization', token);

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

// --- authorization --------------------------------------------------------

test('users rbac: GET /api/users without users.read returns 403', async () => {
  const token = authAs(['roles.read']);

  const res = await request(app).get('/api/users').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('users rbac: POST /api/users with only users.read returns 403', async () => {
  const token = authAs(['users.read']);

  const res = await request(app)
    .post('/api/users')
    .set('Authorization', token)
    .send({ email: 'new@example.com', password: 'secret123', name: 'New User' });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('users rbac: DELETE /api/users/:id with only users.edit returns 403', async () => {
  const token = authAs(['users.edit']);

  const res = await request(app).delete('/api/users/user-2').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('users rbac: DELETE /api/users/:id/permanent with only users.read returns 403', async () => {
  const token = authAs(['users.read']);

  const res = await request(app).delete('/api/users/user-2/permanent').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

// PATCH accepts users.write OR users.edit. An invalid body lets us prove the
// permission gate was passed (400 from validation, not 403) without a DB write.
test('users rbac: PATCH /api/users/:id passes the gate with users.edit alone', async () => {
  const token = authAs(['users.edit']);

  const res = await request(app).patch('/api/users/user-2').set('Authorization', token).send({});

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('users rbac: PATCH /api/users/:id without write/edit returns 403', async () => {
  const token = authAs(['users.read']);

  const res = await request(app)
    .patch('/api/users/user-2')
    .set('Authorization', token)
    .send({ name: 'Renamed' });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

// --- validation -----------------------------------------------------------

test('users rbac: POST /api/users with an invalid body returns 400 with field errors', async () => {
  const token = authAs(['users.write']);

  const res = await request(app)
    .post('/api/users')
    .set('Authorization', token)
    .send({ email: 'not-an-email', password: 'short', name: '' });

  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  const fields = Object.keys(res.body.error.details.fieldErrors);
  assert.ok(fields.includes('email'));
  assert.ok(fields.includes('password'));
  assert.ok(fields.includes('name'));
});

test('users rbac: GET /api/users with limit above 100 returns 400', async () => {
  const token = authAs(['users.read']);

  const res = await request(app).get('/api/users?limit=500').set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

// --- happy path -----------------------------------------------------------

test('users rbac: GET /api/users with users.read returns a paginated list', async () => {
  const token = authAs(['users.read']);
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  let findManyArgs: any;

  stubTransaction();
  stubPrisma('user', 'count', async () => 3);
  stubPrisma('user', 'findMany', async (args: unknown) => {
    findManyArgs = args;
    return [
      {
        id: 'user-2',
        email: 'jane@example.com',
        firstName: 'Jane',
        lastName: 'Doe',
        isActive: true,
        createdAt,
        updatedAt: createdAt,
        roles: [{ role: { id: 'role-admin', name: 'ADMIN' } }],
      },
    ];
  });

  const res = await request(app)
    .get('/api/users?page=1&limit=1&status=ACTIVE')
    .set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(typeof res.body.requestId, 'string');
  assert.deepEqual(res.body.data.meta, { page: 1, limit: 1, total: 3, hasNext: true });
  assert.equal(res.body.data.items.length, 1);
  assert.deepEqual(res.body.data.items[0], {
    id: 'user-2',
    email: 'jane@example.com',
    name: 'Jane Doe',
    status: 'ACTIVE',
    createdAt: createdAt.toISOString(),
    updatedAt: createdAt.toISOString(),
    roles: [{ id: 'role-admin', name: 'ADMIN' }],
    roleId: 'role-admin',
    roleName: 'ADMIN',
  });
  // Query string was coerced and mapped onto the Prisma query.
  assert.equal(findManyArgs.skip, 0);
  assert.equal(findManyArgs.take, 1);
  assert.equal(findManyArgs.where.isActive, true);
  // Password hashes must never be selected.
  assert.equal(findManyArgs.select.passwordHash, undefined);
});
