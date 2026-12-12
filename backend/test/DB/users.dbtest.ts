import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {
  prisma,
  getApp,
  resetDb,
  seedBase,
  login,
  bearer,
  createUserWithRole,
  PASSWORD,
  type Seed,
} from './dbTestUtils';

let seed: Seed;
let admin: string;

test.beforeEach(async () => {
  await resetDb();
  seed = await seedBase();
  admin = await bearer(seed.users.admin.email);
});

test.after(async () => {
  await prisma.$disconnect();
});

test('db users: create without roleId assigns the default USER role and its permissions', async () => {
  const res = await request(getApp())
    .post('/api/users')
    .set('Authorization', admin)
    .send({ email: 'New.Person@Rbac.Test', password: PASSWORD, name: '  New   Person ' });

  assert.equal(res.status, 201);
  assert.equal(res.body.data.user.email, 'new.person@rbac.test');
  assert.equal(res.body.data.user.name, 'New Person');

  const row = await prisma.user.findUnique({
    where: { email: 'new.person@rbac.test' },
    include: {
      roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } },
    },
  });
  assert.ok(row);
  assert.notEqual(row.passwordHash, PASSWORD);
  assert.equal(row.roles.length, 1);
  assert.equal(row.roles[0].role.name, 'USER');
  assert.deepEqual(row.roles[0].role.permissions.map((p) => p.permission.key).sort(), [
    'audit.read',
    'projects.read',
    'users.read',
  ]);

  // The new user can log in with the password that was set.
  await login('new.person@rbac.test');

  const audit = await prisma.auditLog.findFirst({ where: { action: 'USER_CREATED' } });
  assert.equal(audit?.entityId, row.id);
  assert.equal(audit?.actorUserId, seed.users.admin.id);
});

test('db users: a duplicate email returns 409 from the unique index', async () => {
  const res = await request(getApp())
    .post('/api/users')
    .set('Authorization', admin)
    .send({ email: seed.users.viewer.email, password: PASSWORD, name: 'Dup' });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'CONFLICT');
  assert.deepEqual(res.body.error.details, { target: ['User_email_key'] });
  assert.equal(await prisma.user.count({ where: { email: seed.users.viewer.email } }), 1);
});

test('db users: list paginates, searches and filters by status in SQL', async () => {
  for (let i = 0; i < 4; i++) {
    await createUserWithRole(`bulk${i}@rbac.test`, seed.roles.VIEWER, i % 2 === 0);
  }

  const page = await request(getApp()).get('/api/users?page=2&limit=3').set('Authorization', admin);
  assert.equal(page.status, 200);
  assert.equal(page.body.data.meta.total, 7);
  assert.equal(page.body.data.items.length, 3);
  assert.equal(page.body.data.meta.hasNext, true);

  const search = await request(getApp()).get('/api/users?search=BULK').set('Authorization', admin);
  assert.equal(search.body.data.meta.total, 4);

  const inactive = await request(getApp())
    .get('/api/users?status=INACTIVE')
    .set('Authorization', admin);
  assert.deepEqual(inactive.body.data.items.map((u: { email: string }) => u.email).sort(), [
    'bulk1@rbac.test',
    'bulk3@rbac.test',
  ]);
});

test('db users: deactivating revokes sessions and locks the user out at once', async () => {
  const viewer = await login(seed.users.viewer.email);

  const res = await request(getApp())
    .delete(`/api/users/${seed.users.viewer.id}`)
    .set('Authorization', admin);
  assert.equal(res.status, 200);

  const row = await prisma.user.findUnique({ where: { id: seed.users.viewer.id } });
  assert.equal(row?.isActive, false);
  assert.equal(
    await prisma.session.count({ where: { userId: seed.users.viewer.id, revokedAt: null } }),
    0
  );

  const me = await request(getApp())
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${viewer.accessToken}`);
  assert.equal(me.status, 401, 'existing access token is rejected');

  const refresh = await request(getApp())
    .post('/api/auth/refresh')
    .send({ refreshToken: viewer.refreshToken });
  assert.equal(refresh.status, 401, 'existing refresh token is rejected');
});

test('db users: PATCH status INACTIVE also revokes sessions', async () => {
  await login(seed.users.editor.email);
  const res = await request(getApp())
    .patch(`/api/users/${seed.users.editor.id}`)
    .set('Authorization', admin)
    .send({ status: 'INACTIVE' });
  assert.equal(res.status, 200);
  assert.equal(
    await prisma.session.count({ where: { userId: seed.users.editor.id, revokedAt: null } }),
    0
  );
});

test('db users: PATCH roleId replaces all roles and changes effective permissions', async () => {
  const res = await request(getApp())
    .patch(`/api/users/${seed.users.viewer.id}`)
    .set('Authorization', admin)
    .send({ roleId: seed.roles.EDITOR });
  assert.equal(res.status, 200);

  const roles = await prisma.userRole.findMany({ where: { userId: seed.users.viewer.id } });
  assert.deepEqual(
    roles.map((r) => r.roleId),
    [seed.roles.EDITOR]
  );

  const me = await request(getApp())
    .get('/api/auth/me')
    .set('Authorization', await bearer(seed.users.viewer.email));
  assert.ok(me.body.data.permissions.includes('users.edit'));
});

// A non-ADMIN role that can manage users, so the acting user never changes the admin count.
async function opsAuth() {
  const ops = await prisma.role.create({ data: { name: 'OPS' } });
  const perms = await prisma.permission.findMany({
    where: { key: { in: ['users.write', 'users.edit'] } },
  });
  await prisma.rolePermission.createMany({
    data: perms.map((p) => ({ roleId: ops.id, permissionId: p.id })),
  });
  await createUserWithRole('ops@rbac.test', ops.id);
  return bearer('ops@rbac.test');
}

test('db users: the last active ADMIN cannot be deactivated, demoted or deleted', async () => {
  const ops = await opsAuth();
  // An inactive ADMIN must not count towards the remaining admins.
  await createUserWithRole('dormant-admin@rbac.test', seed.roles.ADMIN, false);
  const target = seed.users.admin.id;

  const deactivate = await request(getApp())
    .delete(`/api/users/${target}`)
    .set('Authorization', ops);
  assert.equal(deactivate.status, 400);

  const patchInactive = await request(getApp())
    .patch(`/api/users/${target}`)
    .set('Authorization', ops)
    .send({ status: 'INACTIVE' });
  assert.equal(patchInactive.status, 400);

  const demote = await request(getApp())
    .patch(`/api/users/${target}`)
    .set('Authorization', ops)
    .send({ roleId: seed.roles.VIEWER });
  assert.equal(demote.status, 400);

  const remove = await request(getApp())
    .delete(`/api/users/${target}/permanent`)
    .set('Authorization', ops);
  assert.equal(remove.status, 400);

  const row = await prisma.user.findUnique({ where: { id: target }, include: { roles: true } });
  assert.equal(row?.isActive, true);
  assert.deepEqual(
    row?.roles.map((r) => r.roleId),
    [seed.roles.ADMIN]
  );

  // Once a second active ADMIN exists, the same request succeeds.
  await createUserWithRole('admin2@rbac.test', seed.roles.ADMIN);
  const allowed = await request(getApp()).delete(`/api/users/${target}`).set('Authorization', ops);
  assert.equal(allowed.status, 200);
});

test('db users: permissions are re-read from the database on every request', async () => {
  const editor = await bearer(seed.users.editor.email);
  const before = await request(getApp()).get('/api/users').set('Authorization', editor);
  assert.equal(before.status, 200);

  await prisma.userRole.deleteMany({ where: { userId: seed.users.editor.id } });

  const after = await request(getApp()).get('/api/users').set('Authorization', editor);
  assert.equal(after.status, 403, 'the still-valid token loses access immediately');
});

test('db users: permanent delete cascades sessions and roles, keeps audit rows', async () => {
  await login(seed.users.viewer.email);
  const viewerAuditCount = await prisma.auditLog.count({
    where: { actorUserId: seed.users.viewer.id },
  });
  assert.ok(viewerAuditCount > 0);

  const res = await request(getApp())
    .delete(`/api/users/${seed.users.viewer.id}/permanent`)
    .set('Authorization', admin);
  assert.equal(res.status, 200);

  assert.equal(await prisma.user.count({ where: { id: seed.users.viewer.id } }), 0);
  assert.equal(await prisma.session.count({ where: { userId: seed.users.viewer.id } }), 0);
  assert.equal(await prisma.userRole.count({ where: { userId: seed.users.viewer.id } }), 0);

  // AuditLog.actor is ON DELETE SET NULL: history survives, the link is cleared.
  const orphaned = await prisma.auditLog.count({
    where: { action: 'LOGIN_SUCCESS', actorUserId: null, entityId: seed.users.viewer.id },
  });
  assert.equal(orphaned, viewerAuditCount);
});

test('db users: an admin cannot deactivate or delete their own account', async () => {
  const self = await request(getApp())
    .delete(`/api/users/${seed.users.admin.id}`)
    .set('Authorization', admin);
  assert.equal(self.status, 400);

  const selfDelete = await request(getApp())
    .delete(`/api/users/${seed.users.admin.id}/permanent`)
    .set('Authorization', admin);
  assert.equal(selfDelete.status, 400);
  assert.equal(await prisma.user.count({ where: { id: seed.users.admin.id } }), 1);
});
