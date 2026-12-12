// Success paths of the role and user write endpoints (the RBAC and safety suites
// cover their 401/403/guard paths). Prisma and the audit log are stubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import type { Express } from 'express';
import { Prisma } from '@prisma/client';
import {
  authAs,
  restorePrismaStubs,
  stubExport,
  stubPrisma,
  stubTransaction,
} from '../helpers/rbacTestUtils';
import * as auditLogService from '../../src/services/auditLog.service';
import { verifyPassword } from '../../src/utils/password';

let app: Express;
let audits: Array<{ action: string; entityType: string; entityId?: string | null; meta?: any }>;

test.before(async () => {
  const mod = await import('../../src/app');
  app = mod.createApp();
});

test.beforeEach(() => {
  audits = [];
  stubExport(auditLogService, 'writeAuditLog', async (input: any) => {
    audits.push(input);
  });
});

test.afterEach(() => {
  restorePrismaStubs();
});

const AT = new Date('2026-01-01T00:00:00.000Z');

function role(overrides: Record<string, unknown> = {}) {
  return {
    id: 'role-1',
    name: 'AUDITOR',
    description: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

// Runs prisma.$transaction(async (tx) => ...) against the given fake client.
function stubInteractiveTransaction(tx: Record<string, Record<string, unknown>>) {
  stubPrisma(null, '$transaction', async (fn: (t: unknown) => unknown) => fn(tx));
}

// --- roles ------------------------------------------------------------------

test('roles create: uppercases the name, stores an empty description as null, audits', async () => {
  const token = authAs(['roles.write']);
  let data: any;
  stubPrisma('role', 'create', async (args: any) => {
    data = args.data;
    return role({ name: args.data.name, description: args.data.description });
  });

  const res = await request(app)
    .post('/api/roles')
    .set('Authorization', token)
    .send({ name: ' release  manager ', description: '   ' });

  assert.equal(res.status, 201);
  assert.deepEqual(data, { name: 'RELEASE MANAGER', description: null });
  assert.equal(res.body.data.role.name, 'RELEASE MANAGER');
  assert.deepEqual(
    audits.map((a) => [a.action, a.entityType, a.meta]),
    [['ROLE_CREATED', 'ROLE', { name: 'RELEASE MANAGER', description: null }]]
  );
});

test('roles update: records name and description changes', async () => {
  const token = authAs(['roles.edit']);
  stubPrisma('role', 'findUnique', async () => role({ description: 'Old' }));
  stubPrisma('role', 'update', async (args: any) => role({ ...args.data }));

  const res = await request(app)
    .patch('/api/roles/role-1')
    .set('Authorization', token)
    .send({ name: 'auditors', description: '' });

  assert.equal(res.status, 200);
  assert.deepEqual(audits[0].meta, {
    changes: {
      name: { from: 'AUDITOR', to: 'AUDITORS' },
      description: { from: 'Old', to: null },
    },
  });
});

test('roles update: renaming onto a taken name returns 409', async () => {
  const token = authAs(['roles.edit']);
  stubPrisma('role', 'findUnique', async () => role());
  stubPrisma('role', 'update', async () => {
    throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: 'Role_name_key' },
    });
  });

  const res = await request(app)
    .patch('/api/roles/role-1')
    .set('Authorization', token)
    .send({ name: 'ADMIN' });

  assert.equal(res.status, 409);
  assert.deepEqual(res.body.error.details, { field: 'name' });
  assert.deepEqual(audits, []);
});

test('roles assign: adds the role, and assigning it again still succeeds', async () => {
  const token = authAs(['roles.write']);
  let creates = 0;
  stubPrisma('user', 'findUnique', async () => ({ id: 'user-2' }));
  stubPrisma('role', 'findUnique', async () => ({ id: 'role-1', name: 'AUDITOR' }));
  stubPrisma('userRole', 'create', async () => {
    creates += 1;
    if (creates > 1) throw new Error('duplicate key');
    return {};
  });

  for (let i = 0; i < 2; i++) {
    const res = await request(app)
      .post('/api/roles/assign')
      .set('Authorization', token)
      .send({ userId: 'user-2', roleId: 'role-1' });
    assert.equal(res.status, 200);
  }

  assert.equal(creates, 2);
  assert.deepEqual(audits[0].meta, { roleId: 'role-1', roleName: 'AUDITOR' });
});

test('roles permissions: replacing by ids writes only the diff and audits added/removed', async () => {
  const token = authAs(['roles.edit']);
  const calls: { deleted?: any; created?: any } = {};
  stubInteractiveTransaction({
    role: {
      findUnique: async () => ({
        id: 'role-1',
        name: 'AUDITOR',
        permissions: [
          { permission: { id: 'p-users-read', key: 'users.read' } },
          { permission: { id: 'p-audit-read', key: 'audit.read' } },
        ],
      }),
    },
    permission: {
      findMany: async () => [
        { id: 'p-users-read', key: 'users.read' },
        { id: 'p-roles-read', key: 'roles.read' },
      ],
    },
    rolePermission: {
      deleteMany: async (args: any) => (calls.deleted = args),
      createMany: async (args: any) => (calls.created = args),
    },
  });

  const res = await request(app)
    .post('/api/roles/role-1/permissions')
    .set('Authorization', token)
    .send({ permissionIds: ['p-users-read', 'p-roles-read'] });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.addedKeys, ['roles.read']);
  assert.deepEqual(res.body.data.removedKeys, ['audit.read']);
  assert.deepEqual(calls.deleted.where.permissionId.in, ['p-audit-read']);
  assert.deepEqual(calls.created.data, [{ roleId: 'role-1', permissionId: 'p-roles-read' }]);
  assert.deepEqual(audits[0].meta, {
    roleName: 'AUDITOR',
    added: ['roles.read'],
    removed: ['audit.read'],
    final: ['roles.read', 'users.read'],
  });
});

test('roles permissions: unknown ids return 400 and change nothing', async () => {
  const token = authAs(['roles.edit']);
  let deleted = false;
  stubInteractiveTransaction({
    role: { findUnique: async () => ({ id: 'role-1', name: 'AUDITOR', permissions: [] }) },
    permission: { findMany: async () => [{ id: 'p-1', key: 'users.read' }] },
    rolePermission: {
      deleteMany: async () => (deleted = true),
      createMany: async () => ({}),
    },
  });

  const res = await request(app)
    .put('/api/roles/role-1/permissions')
    .set('Authorization', token)
    .send({ permissionIds: ['p-1', 'p-ghost'] });

  assert.equal(res.status, 400);
  assert.deepEqual(res.body.error.details, { invalidPermissionIds: ['p-ghost'] });
  assert.equal(deleted, false);
});

test('roles permissions: an empty list removes everything and creates nothing', async () => {
  const token = authAs(['roles.edit']);
  const calls: { deleted?: any; created: boolean } = { created: false };
  stubInteractiveTransaction({
    role: {
      findUnique: async () => ({
        id: 'role-1',
        name: 'AUDITOR',
        permissions: [{ permission: { id: 'p-1', key: 'users.read' } }],
      }),
    },
    permission: { findMany: async () => [] },
    rolePermission: {
      deleteMany: async (args: any) => (calls.deleted = args),
      createMany: async () => (calls.created = true),
    },
  });

  const res = await request(app)
    .put('/api/roles/role-1/permissions')
    .set('Authorization', token)
    .send({ permissionKeys: [] });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.removedKeys, ['users.read']);
  assert.deepEqual(calls.deleted.where.permissionId.in, ['p-1']);
  assert.equal(calls.created, false);
});

test('roles delete: an unassigned custom role is deleted and its permission count audited', async () => {
  const token = authAs(['roles.write']);
  let deletedId: unknown;
  stubPrisma('role', 'findUnique', async () => ({ id: 'role-1', name: 'TEMP', description: null }));
  stubPrisma('userRole', 'count', async () => 0);
  stubPrisma('rolePermission', 'count', async () => 3);
  stubPrisma('role', 'delete', async (args: any) => {
    deletedId = args.where.id;
    return {};
  });

  const res = await request(app).delete('/api/roles/role-1/permanent').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(deletedId, 'role-1');
  assert.deepEqual(res.body.data.role, {
    id: 'role-1',
    name: 'TEMP',
    description: null,
    permissionsCount: 3,
  });
  assert.equal(audits[0].action, 'ROLE_DELETED');
});

// --- users ------------------------------------------------------------------

test('users list: search and status map onto the query, newest first', async () => {
  const token = authAs(['users.read']);
  let args: any;
  stubTransaction();
  stubPrisma('user', 'count', async () => 0);
  stubPrisma('user', 'findMany', async (a: any) => {
    args = a;
    return [];
  });

  await request(app)
    .get('/api/users?search=ada&status=INACTIVE&page=2&limit=5')
    .set('Authorization', token)
    .expect(200);

  assert.equal(args.where.isActive, false);
  assert.deepEqual(
    args.where.OR.map((c: any) => Object.keys(c)[0]),
    ['email', 'firstName', 'lastName']
  );
  assert.equal(args.where.OR[0].email.mode, 'insensitive');
  assert.deepEqual(args.orderBy, { createdAt: 'desc' });
  assert.equal(args.skip, 5);
});

function createdUser(data: any) {
  return {
    id: 'user-9',
    email: data.email,
    firstName: data.firstName,
    lastName: data.lastName,
    isActive: data.isActive,
    createdAt: AT,
    updatedAt: AT,
  };
}

test('users create: an unknown roleId returns 400 and creates nobody', async () => {
  const token = authAs(['users.write']);
  stubPrisma('role', 'findUnique', async () => null);
  stubPrisma('user', 'create', async () => {
    throw new Error('user.create must not run');
  });

  const res = await request(app)
    .post('/api/users')
    .set('Authorization', token)
    .send({ email: 'n@example.com', password: 'longenough', name: 'New', roleId: 'ghost' });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Invalid roleId');
  assert.deepEqual(audits, []);
});

test('users create: hashes the password, splits the name and assigns the chosen role', async () => {
  const token = authAs(['users.write']);
  let userData: any;
  let assigned: any;
  stubPrisma('role', 'findUnique', async () => ({ id: 'role-editor' }));
  stubPrisma('user', 'create', async (args: any) => {
    userData = args.data;
    return createdUser(args.data);
  });
  stubPrisma('userRole', 'create', async (args: any) => (assigned = args.data));

  const res = await request(app).post('/api/users').set('Authorization', token).send({
    email: 'Ada@Example.com',
    password: 'longenough',
    name: ' Ada  King Lovelace ',
    status: 'INACTIVE',
    roleId: 'role-editor',
  });

  assert.equal(res.status, 201);
  assert.equal(userData.email, 'ada@example.com');
  assert.equal(userData.firstName, 'Ada');
  assert.equal(userData.lastName, 'King Lovelace');
  assert.equal(userData.isActive, false);
  assert.notEqual(userData.passwordHash, 'longenough');
  assert.equal(await verifyPassword('longenough', userData.passwordHash), true);
  assert.deepEqual(assigned, { userId: 'user-9', roleId: 'role-editor' });
  assert.equal(res.body.data.user.status, 'INACTIVE');
  assert.equal('passwordHash' in res.body.data.user, false);
  assert.equal(audits[0].action, 'USER_CREATED');
});

test('users create: without a roleId the default USER role is ensured and assigned', async () => {
  const token = authAs(['users.write']);
  let upsertedRole: any;
  const upsertedKeys: string[] = [];
  let grants: any;
  let assigned: any;
  stubPrisma('user', 'create', async (args: any) => createdUser(args.data));
  stubPrisma('role', 'upsert', async (args: any) => {
    upsertedRole = args;
    return { id: 'role-user', name: 'USER' };
  });
  stubPrisma('permission', 'upsert', async (args: any) => {
    upsertedKeys.push(args.where.key);
    return { id: `p-${args.where.key}`, key: args.where.key };
  });
  stubPrisma('rolePermission', 'createMany', async (args: any) => (grants = args));
  stubPrisma('userRole', 'create', async (args: any) => (assigned = args.data));

  const res = await request(app)
    .post('/api/users')
    .set('Authorization', token)
    .send({ email: 'n@example.com', password: 'longenough', name: 'New' });

  assert.equal(res.status, 201);
  assert.equal(upsertedRole.where.name, 'USER');
  assert.deepEqual(upsertedKeys.sort(), ['audit.read', 'projects.read', 'users.read']);
  assert.equal(grants.skipDuplicates, true);
  assert.equal(grants.data.length, 3);
  assert.deepEqual(assigned, { userId: 'user-9', roleId: 'role-user' });
});

test('users create: a duplicate email returns 409 with the index as target', async () => {
  const token = authAs(['users.write']);
  stubPrisma('user', 'create', async () => {
    throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: 'test',
      meta: { target: ['email'] },
    });
  });

  const res = await request(app)
    .post('/api/users')
    .set('Authorization', token)
    .send({ email: 'dup@example.com', password: 'longenough', name: 'Dup' });

  assert.equal(res.status, 409);
  assert.deepEqual(res.body.error.details, { target: ['email'] });
  assert.deepEqual(audits, []);
});

test('users update: email, name and password changes are applied and audited without the password', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  let data: any;
  stubPrisma('user', 'findUnique', async () => ({
    id: 'user-5',
    email: 'old@example.com',
    firstName: 'Old',
    lastName: null,
    isActive: true,
    createdAt: AT,
    updatedAt: AT,
    roles: [{ roleId: 'role-viewer', role: { name: 'VIEWER' } }],
  }));
  stubPrisma('user', 'update', async (args: any) => {
    data = args.data;
    return {
      id: 'user-5',
      email: args.data.email,
      firstName: args.data.firstName,
      lastName: args.data.lastName,
      isActive: true,
      createdAt: AT,
      updatedAt: AT,
    };
  });
  stubTransaction();

  const res = await request(app)
    .patch('/api/users/user-5')
    .set('Authorization', token)
    .send({ email: 'New@Example.com', name: 'New Name', password: 'newpassword' });

  assert.equal(res.status, 200);
  assert.equal(data.email, 'new@example.com');
  assert.equal(await verifyPassword('newpassword', data.passwordHash), true);
  assert.deepEqual(audits[0].meta.changes, {
    email: { from: 'old@example.com', to: 'new@example.com' },
    name: { from: 'Old', to: 'New Name' },
    password: { from: null, to: 'updated' },
  });
  assert.ok(!JSON.stringify(audits[0].meta).includes('newpassword'));
});
