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

test('roles rbac: GET /api/roles without a token returns 401', async () => {
  const res = await request(app).get('/api/roles');

  assert.equal(res.status, 401);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

// --- authorization --------------------------------------------------------

test('roles rbac: GET /api/roles without roles.read returns 403', async () => {
  const token = authAs(['users.read']);

  const res = await request(app).get('/api/roles').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('roles rbac: POST /api/roles with only roles.read returns 403', async () => {
  const token = authAs(['roles.read']);

  const res = await request(app)
    .post('/api/roles')
    .set('Authorization', token)
    .send({ name: 'AUDITOR' });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

// Assigning roles is privilege escalation territory: roles.edit must not be enough.
test('roles rbac: POST /api/roles/assign with only roles.edit returns 403', async () => {
  const token = authAs(['roles.edit']);

  const res = await request(app)
    .post('/api/roles/assign')
    .set('Authorization', token)
    .send({ userId: 'user-2', roleId: 'role-admin' });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('roles rbac: DELETE /api/roles/:id/permanent with only roles.edit returns 403', async () => {
  const token = authAs(['roles.edit']);

  const res = await request(app).delete('/api/roles/role-2/permanent').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('roles rbac: PUT /api/roles/:roleId/permissions without write/edit returns 403', async () => {
  const token = authAs(['roles.read']);

  const res = await request(app)
    .put('/api/roles/role-2/permissions')
    .set('Authorization', token)
    .send({ permissionKeys: ['users.read'] });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

// PATCH and permission replacement accept roles.write OR roles.edit. An invalid
// body proves the gate was passed (400, not 403) without a DB write.
test('roles rbac: PATCH /api/roles/:id passes the gate with roles.edit alone', async () => {
  const token = authAs(['roles.edit']);

  const res = await request(app).patch('/api/roles/role-2').set('Authorization', token).send({});

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('roles rbac: PUT /api/roles/:roleId/permissions passes the gate with roles.edit alone', async () => {
  const token = authAs(['roles.edit']);

  const res = await request(app)
    .put('/api/roles/role-2/permissions')
    .set('Authorization', token)
    .send({ permissionKeys: ['users.read'], permissionIds: ['perm-1'] });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

// --- validation -----------------------------------------------------------

test('roles rbac: POST /api/roles rejects unknown fields (strict schema)', async () => {
  const token = authAs(['roles.write']);

  const res = await request(app)
    .post('/api/roles')
    .set('Authorization', token)
    .send({ name: 'AUDITOR', isSuperuser: true });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('roles rbac: POST /api/roles/:id/permissions rejects duplicate keys', async () => {
  const token = authAs(['roles.write']);

  const res = await request(app)
    .post('/api/roles/role-2/permissions')
    .set('Authorization', token)
    .send({ permissionKeys: ['users.read', 'users.read'] });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

// --- happy path -----------------------------------------------------------

test('roles rbac: GET /api/roles with roles.read returns a paginated list', async () => {
  const token = authAs(['roles.read']);
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  let findManyArgs: any;

  stubTransaction();
  stubPrisma('role', 'count', async () => 45);
  stubPrisma('role', 'findMany', async (args: unknown) => {
    findManyArgs = args;
    return [
      {
        id: 'role-admin',
        name: 'ADMIN',
        description: 'Full access',
        createdAt,
        updatedAt: createdAt,
        permissions: [
          { permission: { id: 'p2', key: 'users.write' } },
          { permission: { id: 'p1', key: 'roles.read' } },
        ],
      },
    ];
  });

  const res = await request(app)
    .get('/api/roles?page=2&limit=20&search=adm')
    .set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.data.page, 2);
  assert.equal(res.body.data.limit, 20);
  assert.equal(res.body.data.total, 45);
  assert.equal(res.body.data.totalPages, 3);
  assert.deepEqual(res.body.data.roles[0], {
    id: 'role-admin',
    name: 'ADMIN',
    description: 'Full access',
    createdAt: createdAt.toISOString(),
    updatedAt: createdAt.toISOString(),
    permissions: [
      { id: 'p1', key: 'roles.read' },
      { id: 'p2', key: 'users.write' },
    ],
  });
  assert.equal(findManyArgs.skip, 20);
  assert.equal(findManyArgs.take, 20);
  assert.ok(Array.isArray(findManyArgs.where.OR));
});
