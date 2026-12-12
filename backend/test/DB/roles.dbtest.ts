import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {
  prisma,
  getApp,
  resetDb,
  seedBase,
  bearer,
  createUserWithRole,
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

async function rolePermissionKeys(roleId: string) {
  const rows = await prisma.rolePermission.findMany({
    where: { roleId },
    include: { permission: true },
  });
  return rows.map((r) => r.permission.key).sort();
}

test('db roles: create normalises the name and a duplicate returns 409', async () => {
  const created = await request(getApp())
    .post('/api/roles')
    .set('Authorization', admin)
    .send({ name: '  release   manager ', description: 'Ships things' });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.role.name, 'RELEASE MANAGER');
  assert.equal(await prisma.role.count({ where: { name: 'RELEASE MANAGER' } }), 1);

  const dup = await request(getApp())
    .post('/api/roles')
    .set('Authorization', admin)
    .send({ name: 'release manager' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.message, 'Role name already exists');
  assert.deepEqual(dup.body.error.details, { field: 'name' });
  assert.equal(await prisma.role.count({ where: { name: 'RELEASE MANAGER' } }), 1);
});

test('db roles: renaming onto an existing name returns 409 and changes nothing', async () => {
  const res = await request(getApp())
    .patch(`/api/roles/${seed.roles.VIEWER}`)
    .set('Authorization', admin)
    .send({ name: 'editor' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.message, 'Role name already exists');
  const row = await prisma.role.findUnique({ where: { id: seed.roles.VIEWER } });
  assert.equal(row?.name, 'VIEWER');
});

test('db roles: list returns roles with their permissions from the join table', async () => {
  const res = await request(getApp()).get('/api/roles?limit=2').set('Authorization', admin);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.total, 3);
  assert.equal(res.body.data.totalPages, 2);
  assert.deepEqual(
    res.body.data.roles.map((r: { name: string }) => r.name),
    ['ADMIN', 'EDITOR']
  );
  assert.equal(res.body.data.roles[0].permissions.length, 11);
});

test('db roles: replacing permissions writes the diff and takes effect for holders', async () => {
  const res = await request(getApp())
    .put(`/api/roles/${seed.roles.VIEWER}/permissions`)
    .set('Authorization', admin)
    .send({ permissionKeys: ['users.read', 'projects.write'] });

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.addedKeys, ['projects.write']);
  assert.deepEqual(res.body.data.removedKeys.sort(), [
    'audit.read',
    'permissions.read',
    'projects.read',
    'roles.read',
  ]);
  assert.deepEqual(await rolePermissionKeys(seed.roles.VIEWER), ['projects.write', 'users.read']);

  // The viewer's existing token now has projects.write and lost projects.read.
  const viewer = await bearer(seed.users.viewer.email);
  const create = await request(getApp())
    .post('/api/projects')
    .set('Authorization', viewer)
    .send({ name: 'Viewer project' });
  assert.equal(create.status, 201);
  const list = await request(getApp()).get('/api/projects').set('Authorization', viewer);
  assert.equal(list.status, 403);

  const audit = await prisma.auditLog.findFirst({ where: { action: 'ROLE_PERMISSION_UPDATED' } });
  assert.equal(audit?.entityId, seed.roles.VIEWER);
});

test('db roles: unknown permission keys roll back the whole replacement', async () => {
  const before = await rolePermissionKeys(seed.roles.EDITOR);
  const res = await request(getApp())
    .put(`/api/roles/${seed.roles.EDITOR}/permissions`)
    .set('Authorization', admin)
    .send({ permissionKeys: ['users.read', 'does.not.exist'] });

  assert.equal(res.status, 400);
  assert.deepEqual(res.body.error.details, { invalidPermissionKeys: ['does.not.exist'] });
  assert.deepEqual(await rolePermissionKeys(seed.roles.EDITOR), before);
});

test('db roles: an empty permission list removes every permission', async () => {
  const res = await request(getApp())
    .put(`/api/roles/${seed.roles.VIEWER}/permissions`)
    .set('Authorization', admin)
    .send({ permissionKeys: [] });
  assert.equal(res.status, 200);
  assert.deepEqual(await rolePermissionKeys(seed.roles.VIEWER), []);
});

test('db roles: assign is idempotent and adds a second role', async () => {
  for (let i = 0; i < 2; i++) {
    const res = await request(getApp())
      .post('/api/roles/assign')
      .set('Authorization', admin)
      .send({ userId: seed.users.viewer.id, roleId: seed.roles.EDITOR });
    assert.equal(res.status, 200);
  }
  const roles = await prisma.userRole.findMany({ where: { userId: seed.users.viewer.id } });
  assert.deepEqual(
    roles.map((r) => r.roleId).sort(),
    [seed.roles.EDITOR, seed.roles.VIEWER].sort()
  );
});

test('db roles: system roles and assigned roles cannot be deleted', async () => {
  const system = await request(getApp())
    .delete(`/api/roles/${seed.roles.EDITOR}/permanent`)
    .set('Authorization', admin);
  assert.equal(system.status, 400);

  const custom = await prisma.role.create({ data: { name: 'AUDITOR' } });
  const user = await createUserWithRole('auditor@rbac.test', custom.id);
  const assigned = await request(getApp())
    .delete(`/api/roles/${custom.id}/permanent`)
    .set('Authorization', admin);
  assert.equal(assigned.status, 400);
  assert.equal(assigned.body.error.details.assignedCount, 1);

  await prisma.userRole.deleteMany({ where: { userId: user.id } });
  assert.equal(await prisma.role.count({ where: { id: seed.roles.EDITOR } }), 1);
});

test('db roles: deleting an unused custom role cascades its permission links', async () => {
  const custom = await prisma.role.create({ data: { name: 'TEMP' } });
  const perm = await prisma.permission.findUniqueOrThrow({ where: { key: 'users.read' } });
  await prisma.rolePermission.create({ data: { roleId: custom.id, permissionId: perm.id } });

  const res = await request(getApp())
    .delete(`/api/roles/${custom.id}/permanent`)
    .set('Authorization', admin);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.role.permissionsCount, 1);
  assert.equal(await prisma.role.count({ where: { id: custom.id } }), 0);
  assert.equal(await prisma.rolePermission.count({ where: { roleId: custom.id } }), 0);
  assert.equal(await prisma.permission.count({ where: { id: perm.id } }), 1);
});
