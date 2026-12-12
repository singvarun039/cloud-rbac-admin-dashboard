// Business rules that protect against lock-out and data loss, plus the
// 404 / 409 paths of the write endpoints. Prisma and the audit log are stubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import type { Express } from 'express';
import { Prisma } from '@prisma/client';
import { authAs, restorePrismaStubs, stubExport, stubPrisma } from '../helpers/rbacTestUtils';
import * as auditLogService from '../../src/services/auditLog.service';

let app: Express;
let auditActions: string[];

test.before(async () => {
  const mod = await import('../../src/app');
  app = mod.createApp();
});

test.beforeEach(() => {
  auditActions = [];
  stubExport(auditLogService, 'writeAuditLog', async (input: { action: string }) => {
    auditActions.push(input.action);
  });
});

test.afterEach(() => {
  restorePrismaStubs();
});

// Fails the test if a destructive query runs that a guard should have blocked.
function forbidPrisma(target: string | null, method: string) {
  stubPrisma(target, method, async () => {
    throw new Error(`prisma.${target ?? '(client)'}.${method} must not run for this request`);
  });
}

function uniqueViolation(target: string[]) {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: { target },
  });
}

function adminUser(id: string, isActive = true) {
  return {
    id,
    email: `${id}@example.com`,
    firstName: 'Admin',
    lastName: null,
    isActive,
    roles: [{ role: { name: 'ADMIN' } }],
  };
}

// --- users: permanent delete ----------------------------------------------

test('safety: an admin cannot permanently delete their own account', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  forbidPrisma('user', 'delete');

  const res = await request(app).delete('/api/users/admin-1/permanent').set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Cannot delete self');
  assert.deepEqual(auditActions, []);
});

test('safety: the last active ADMIN cannot be permanently deleted', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubPrisma('user', 'findUnique', async () => adminUser('admin-2'));
  stubPrisma('userRole', 'count', async () => 1);
  forbidPrisma('user', 'delete');

  const res = await request(app).delete('/api/users/admin-2/permanent').set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Cannot delete last admin');
  assert.deepEqual(auditActions, []);
});

test('safety: an ADMIN can be deleted while another active ADMIN remains', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  let deletedId: unknown;
  stubPrisma('user', 'findUnique', async () => adminUser('admin-2'));
  stubPrisma('userRole', 'count', async () => 2);
  stubPrisma('user', 'delete', async (args: any) => {
    deletedId = args.where.id;
    return {};
  });

  const res = await request(app).delete('/api/users/admin-2/permanent').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, { success: true });
  assert.equal(deletedId, 'admin-2');
  assert.deepEqual(auditActions, ['USER_DELETED']);
});

test('safety: permanently deleting a missing user returns 404', async () => {
  const token = authAs(['users.write']);
  stubPrisma('user', 'findUnique', async () => null);

  const res = await request(app).delete('/api/users/ghost/permanent').set('Authorization', token);

  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});

// --- users: deactivate / update -------------------------------------------

test('safety: deactivating a missing user returns 404', async () => {
  const token = authAs(['users.write']);
  stubPrisma('user', 'findUnique', async () => null);

  const res = await request(app).delete('/api/users/ghost').set('Authorization', token);

  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});

test('safety: deactivating an already inactive user is idempotent', async () => {
  const token = authAs(['users.write']);
  stubPrisma('user', 'findUnique', async () => ({ ...adminUser('user-2', false), createdAt: new Date() }));
  forbidPrisma('user', 'update');

  const res = await request(app).delete('/api/users/user-2').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(auditActions, []);
});

test('safety: an admin cannot deactivate their own account', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  forbidPrisma('user', 'update');

  const res = await request(app).delete('/api/users/admin-1').set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Cannot deactivate self');
  assert.deepEqual(auditActions, []);
});

test('safety: the last active ADMIN cannot be deactivated', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubPrisma('user', 'findUnique', async () => ({ ...adminUser('admin-2'), createdAt: new Date() }));
  stubPrisma('userRole', 'count', async () => 1);
  forbidPrisma('user', 'update');

  const res = await request(app).delete('/api/users/admin-2').set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Cannot deactivate last admin');
  assert.deepEqual(auditActions, []);
});

test('safety: an ADMIN can be deactivated while another active ADMIN remains', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  const createdAt = new Date();
  let revokeWhere: any;
  stubPrisma('user', 'findUnique', async () => ({ ...adminUser('admin-2'), createdAt }));
  stubPrisma('userRole', 'count', async () => 2);
  stubPrisma('user', 'update', async () => ({ ...adminUser('admin-2', false), createdAt }));
  stubPrisma('session', 'updateMany', async (args: any) => {
    revokeWhere = args.where;
    return { count: 2 };
  });
  stubPrisma(null, '$transaction', async (ops: unknown[]) => Promise.all(ops));

  const res = await request(app).delete('/api/users/admin-2').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(auditActions, ['USER_DEACTIVATED']);
  // Deactivation revokes every open session of that user.
  assert.deepEqual(revokeWhere, { userId: 'admin-2', revokedAt: null });
});

// PATCH /api/users/:id can also remove access: status INACTIVE, or a roleId
// (which replaces all roles). It must follow the same rules.
function stubUserUpdateFlow(target: ReturnType<typeof adminUser>, newRole?: { id: string; name: string }) {
  const createdAt = new Date();
  stubPrisma('user', 'findUnique', async () => ({
    ...target,
    createdAt,
    updatedAt: createdAt,
    roles: target.roles.map((r) => ({ roleId: `role-${r.role.name}`, role: r.role })),
  }));
  if (newRole) stubPrisma('role', 'findUnique', async () => newRole);
  stubPrisma('user', 'update', async () => ({ ...target, createdAt, updatedAt: createdAt }));
  stubPrisma('userRole', 'deleteMany', async () => ({ count: 1 }));
  stubPrisma('userRole', 'create', async () => ({}));
  stubPrisma(null, '$transaction', async (ops: unknown[]) => Promise.all(ops));
}

test('safety: an admin cannot set their own status to INACTIVE', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubUserUpdateFlow(adminUser('admin-1'));
  forbidPrisma(null, '$transaction');

  const res = await request(app)
    .patch('/api/users/admin-1')
    .set('Authorization', token)
    .send({ status: 'INACTIVE' });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Cannot deactivate self');
});

test('safety: PATCH cannot set the last active ADMIN to INACTIVE', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubUserUpdateFlow(adminUser('admin-2'));
  stubPrisma('userRole', 'count', async () => 1);
  forbidPrisma(null, '$transaction');

  const res = await request(app)
    .patch('/api/users/admin-2')
    .set('Authorization', token)
    .send({ status: 'INACTIVE' });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Cannot deactivate last admin');
  assert.deepEqual(auditActions, []);
});

test('safety: PATCH cannot move the last active ADMIN to a non-admin role', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubUserUpdateFlow(adminUser('admin-2'), { id: 'role-VIEWER', name: 'VIEWER' });
  stubPrisma('userRole', 'count', async () => 1);
  forbidPrisma(null, '$transaction');

  const res = await request(app)
    .patch('/api/users/admin-2')
    .set('Authorization', token)
    .send({ roleId: 'role-VIEWER' });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Cannot demote last admin');
});

test('safety: the last active ADMIN can demote themselves only if another ADMIN remains', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubUserUpdateFlow(adminUser('admin-1'), { id: 'role-VIEWER', name: 'VIEWER' });
  stubPrisma('userRole', 'count', async () => 2);

  const res = await request(app)
    .patch('/api/users/admin-1')
    .set('Authorization', token)
    .send({ roleId: 'role-VIEWER' });

  assert.equal(res.status, 200);
  assert.deepEqual(auditActions, ['USER_UPDATED']);
});

test('safety: re-assigning ADMIN to the last admin is allowed', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubUserUpdateFlow(adminUser('admin-2'), { id: 'role-ADMIN', name: 'ADMIN' });
  forbidPrisma('userRole', 'count');

  const res = await request(app)
    .patch('/api/users/admin-2')
    .set('Authorization', token)
    .send({ roleId: 'role-ADMIN' });

  assert.equal(res.status, 200);
});

test('safety: harmless edits to the last admin are not blocked', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubUserUpdateFlow(adminUser('admin-1'));
  forbidPrisma('userRole', 'count');

  const res = await request(app)
    .patch('/api/users/admin-1')
    .set('Authorization', token)
    .send({ name: 'Renamed Admin', status: 'ACTIVE' });

  assert.equal(res.status, 200);
  assert.deepEqual(auditActions, ['USER_UPDATED']);
});

test('safety: PATCH status INACTIVE revokes the user\'s sessions', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  const target = { ...adminUser('user-5'), roles: [{ role: { name: 'VIEWER' } }] };
  stubUserUpdateFlow(target);
  let revokeWhere: any;
  stubPrisma('session', 'updateMany', async (args: any) => {
    revokeWhere = args.where;
    return { count: 1 };
  });

  const res = await request(app)
    .patch('/api/users/user-5')
    .set('Authorization', token)
    .send({ status: 'INACTIVE' });

  assert.equal(res.status, 200);
  assert.deepEqual(revokeWhere, { userId: 'user-5', revokedAt: null });
});

test('safety: PATCH without deactivation does not touch sessions', async () => {
  const token = authAs(['users.write'], { userId: 'admin-1' });
  stubUserUpdateFlow({ ...adminUser('user-5'), roles: [{ role: { name: 'VIEWER' } }] });
  forbidPrisma('session', 'updateMany');

  const res = await request(app)
    .patch('/api/users/user-5')
    .set('Authorization', token)
    .send({ name: 'New Name' });

  assert.equal(res.status, 200);
});

test('safety: updating a missing user returns 404', async () => {
  const token = authAs(['users.write']);
  stubPrisma('user', 'findUnique', async () => null);

  const res = await request(app)
    .patch('/api/users/ghost')
    .set('Authorization', token)
    .send({ name: 'Nobody' });

  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});

// --- roles: delete --------------------------------------------------------

for (const name of ['ADMIN', 'EDITOR', 'USER', 'VIEWER']) {
  test(`safety: system role ${name} cannot be deleted`, async () => {
    const token = authAs(['roles.write']);
    stubPrisma('role', 'findUnique', async () => ({ id: `role-${name}`, name, description: null }));
    forbidPrisma('role', 'delete');

    const res = await request(app)
      .delete(`/api/roles/role-${name}/permanent`)
      .set('Authorization', token);

    assert.equal(res.status, 400);
    assert.equal(res.body.error.message, 'System roles cannot be deleted');
  });
}

test('safety: a role still assigned to users cannot be deleted', async () => {
  const token = authAs(['roles.write']);
  stubPrisma('role', 'findUnique', async () => ({ id: 'role-x', name: 'AUDITOR', description: null }));
  stubPrisma('userRole', 'count', async () => 3);
  forbidPrisma('role', 'delete');

  const res = await request(app).delete('/api/roles/role-x/permanent').set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.message, 'Role is assigned to users; reassign users before deleting');
  assert.deepEqual(res.body.error.details, { roleId: 'role-x', assignedCount: 3 });
});

test('safety: deleting a missing role returns 404', async () => {
  const token = authAs(['roles.write']);
  stubPrisma('role', 'findUnique', async () => null);

  const res = await request(app).delete('/api/roles/ghost/permanent').set('Authorization', token);

  assert.equal(res.status, 404);
});

// --- roles: create / update / assign / permissions ------------------------

test('safety: creating a role with a taken name returns 409', async () => {
  const token = authAs(['roles.write']);
  stubPrisma('role', 'create', async () => {
    throw uniqueViolation(['name']);
  });

  const res = await request(app)
    .post('/api/roles')
    .set('Authorization', token)
    .send({ name: 'auditor' });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'CONFLICT');
  assert.equal(res.body.error.message, 'Role name already exists');
  assert.deepEqual(auditActions, []);
});

test('safety: updating a missing role returns 404', async () => {
  const token = authAs(['roles.write']);
  stubPrisma('role', 'findUnique', async () => null);

  const res = await request(app)
    .patch('/api/roles/ghost')
    .set('Authorization', token)
    .send({ description: 'x' });

  assert.equal(res.status, 404);
});

test('safety: assigning a role to a missing user returns 404', async () => {
  const token = authAs(['roles.write']);
  stubPrisma('user', 'findUnique', async () => null);
  stubPrisma('role', 'findUnique', async () => ({ id: 'role-1', name: 'AUDITOR' }));
  forbidPrisma('userRole', 'create');

  const res = await request(app)
    .post('/api/roles/assign')
    .set('Authorization', token)
    .send({ userId: 'ghost', roleId: 'role-1' });

  assert.equal(res.status, 404);
  assert.equal(res.body.error.message, 'User not found');
});

test('safety: assigning a missing role returns 404', async () => {
  const token = authAs(['roles.write']);
  stubPrisma('user', 'findUnique', async () => ({ id: 'user-2' }));
  stubPrisma('role', 'findUnique', async () => null);
  forbidPrisma('userRole', 'create');

  const res = await request(app)
    .post('/api/roles/assign')
    .set('Authorization', token)
    .send({ userId: 'user-2', roleId: 'ghost' });

  assert.equal(res.status, 404);
  assert.equal(res.body.error.message, 'Role not found');
});

test('safety: replacing permissions with unknown keys returns 400 and changes nothing', async () => {
  const token = authAs(['roles.write']);
  let deleted = false;
  const tx = {
    role: {
      findUnique: async () => ({ id: 'role-1', name: 'AUDITOR', permissions: [] }),
    },
    permission: {
      findMany: async () => [{ id: 'p1', key: 'users.read' }],
    },
    rolePermission: {
      deleteMany: async () => {
        deleted = true;
      },
      createMany: async () => {},
    },
  };
  stubPrisma(null, '$transaction', async (fn: (t: typeof tx) => unknown) => fn(tx));

  const res = await request(app)
    .put('/api/roles/role-1/permissions')
    .set('Authorization', token)
    .send({ permissionKeys: ['users.read', 'users.superpower'] });

  assert.equal(res.status, 400);
  assert.deepEqual(res.body.error.details, { invalidPermissionKeys: ['users.superpower'] });
  assert.equal(deleted, false);
});

// --- projects -------------------------------------------------------------

test('safety: creating a project with a taken name returns 409', async () => {
  const token = authAs(['projects.write']);
  stubPrisma('project', 'create', async () => {
    throw uniqueViolation(['name']);
  });

  const res = await request(app)
    .post('/api/projects')
    .set('Authorization', token)
    .send({ name: 'Apollo' });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.message, 'Project name already exists');
});

test('safety: updating a missing or archived project returns 404', async () => {
  const token = authAs(['projects.write']);
  stubPrisma('project', 'findFirst', async () => null);
  forbidPrisma('project', 'update');

  const res = await request(app)
    .patch('/api/projects/ghost')
    .set('Authorization', token)
    .send({ name: 'Renamed' });

  assert.equal(res.status, 404);
  assert.equal(res.body.error.message, 'Project not found');
});

test('safety: archiving a missing or already archived project returns 404', async () => {
  const token = authAs(['projects.write']);
  stubPrisma('project', 'findFirst', async () => null);
  forbidPrisma('project', 'update');

  const res = await request(app).delete('/api/projects/ghost').set('Authorization', token);

  assert.equal(res.status, 404);
});
