import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { prisma, getApp, resetDb, seedBase, bearer, type Seed } from './dbTestUtils';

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

test('db projects: create, list, archive and includeArchived', async () => {
  const created = await request(getApp())
    .post('/api/projects')
    .set('Authorization', admin)
    .send({ name: '  Platform   Core ', ownerId: seed.users.editor.id });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.project.name, 'Platform Core');
  const id = created.body.data.project.id;

  await prisma.project.create({ data: { name: 'Old thing', isArchived: true } });

  const list = await request(getApp()).get('/api/projects').set('Authorization', admin);
  assert.deepEqual(
    list.body.data.items.map((p: { name: string }) => p.name),
    ['Platform Core']
  );

  const archive = await request(getApp()).delete(`/api/projects/${id}`).set('Authorization', admin);
  assert.equal(archive.status, 200);
  assert.equal((await prisma.project.findUnique({ where: { id } }))?.isArchived, true);

  const again = await request(getApp()).delete(`/api/projects/${id}`).set('Authorization', admin);
  assert.equal(again.status, 404);

  const patchArchived = await request(getApp())
    .patch(`/api/projects/${id}`)
    .set('Authorization', admin)
    .send({ name: 'Renamed' });
  assert.equal(patchArchived.status, 404);

  const all = await request(getApp())
    .get('/api/projects?includeArchived=true')
    .set('Authorization', admin);
  assert.equal(all.body.data.meta.total, 2);

  // "false" is a string in the query: it must hide both archived projects, not show them.
  const activeOnly = await request(getApp())
    .get('/api/projects?includeArchived=false')
    .set('Authorization', admin);
  assert.equal(activeOnly.status, 200);
  assert.equal(activeOnly.body.data.meta.total, 0);
});

test('db projects: an unknown ownerId is rejected by the foreign key', async () => {
  const res = await request(getApp())
    .post('/api/projects')
    .set('Authorization', admin)
    .send({ name: 'Orphan', ownerId: 'no-such-user' });
  assert.equal(res.status, 409);
  assert.equal(await prisma.project.count(), 0);
});

test('db projects: deleting the owner keeps the project with no owner', async () => {
  const project = await prisma.project.create({
    data: { name: 'Owned', ownerId: seed.users.viewer.id },
  });
  await request(getApp())
    .delete(`/api/users/${seed.users.viewer.id}/permanent`)
    .set('Authorization', admin)
    .expect(200);
  const row = await prisma.project.findUnique({ where: { id: project.id } });
  assert.equal(row?.ownerId, null);
});

// Enforced by the partial expression index "Project_name_active_ci_key"
// (migration 20261212120000_project_name_unique_active).
test('db projects: a taken name returns 409, ignoring case', async () => {
  await request(getApp())
    .post('/api/projects')
    .set('Authorization', admin)
    .send({ name: 'Duplicate me' })
    .expect(201);

  const dup = await request(getApp())
    .post('/api/projects')
    .set('Authorization', admin)
    .send({ name: '  DUPLICATE   me ' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'CONFLICT');
  assert.equal(dup.body.error.message, 'Project name already exists');
  assert.deepEqual(dup.body.error.details, { field: 'name' });
  assert.equal(await prisma.project.count(), 1);
  assert.equal(await prisma.auditLog.count({ where: { action: 'PROJECT_CREATED' } }), 1);
});

test('db projects: renaming onto a taken name returns 409 and changes nothing', async () => {
  await prisma.project.create({ data: { name: 'Alpha' } });
  const beta = await prisma.project.create({ data: { name: 'Beta' } });

  const res = await request(getApp())
    .patch(`/api/projects/${beta.id}`)
    .set('Authorization', admin)
    .send({ name: 'alpha' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.message, 'Project name already exists');
  assert.equal((await prisma.project.findUnique({ where: { id: beta.id } }))?.name, 'Beta');

  // Renaming to its own name (or a case change of it) is not a conflict.
  const self = await request(getApp())
    .patch(`/api/projects/${beta.id}`)
    .set('Authorization', admin)
    .send({ name: 'BETA' });
  assert.equal(self.status, 200);
});

test('db projects: archiving a project frees its name', async () => {
  const old = await prisma.project.create({ data: { name: 'Reusable' } });
  await request(getApp()).delete(`/api/projects/${old.id}`).set('Authorization', admin).expect(200);

  const reuse = await request(getApp())
    .post('/api/projects')
    .set('Authorization', admin)
    .send({ name: 'Reusable' });
  assert.equal(reuse.status, 201);

  // Several archived projects may share a name.
  await request(getApp())
    .delete(`/api/projects/${reuse.body.data.project.id}`)
    .set('Authorization', admin)
    .expect(200);
  assert.equal(await prisma.project.count({ where: { name: 'Reusable', isArchived: true } }), 2);
});

test('db audit: every mutation writes an audit row that the API can filter', async () => {
  const created = await request(getApp())
    .post('/api/projects')
    .set('Authorization', admin)
    .send({ name: 'Audited' });
  await request(getApp())
    .patch(`/api/projects/${created.body.data.project.id}`)
    .set('Authorization', admin)
    .send({ name: 'Audited 2' });

  const res = await request(getApp())
    .get('/api/audit-logs?entityType=PROJECT')
    .set('Authorization', admin);
  assert.equal(res.status, 200);
  const actions = res.body.data.items.map((r: { action: string }) => r.action);
  assert.deepEqual(actions, ['PROJECT_UPDATED', 'PROJECT_CREATED']);
  assert.equal(res.body.data.items[0].actor.email, seed.users.admin.email);
  assert.deepEqual(res.body.data.items[0].meta.changes.name, { from: 'Audited', to: 'Audited 2' });

  const byEmail = await request(getApp())
    .get(`/api/audit-logs?actorEmail=${seed.users.admin.email.toUpperCase()}&action=LOGIN_SUCCESS`)
    .set('Authorization', admin);
  assert.equal(byEmail.body.data.meta.total, 1);

  const future = await request(getApp())
    .get('/api/audit-logs?dateFrom=2999-01-01')
    .set('Authorization', admin);
  assert.equal(future.body.data.meta.total, 0);
});

test('db dashboard: KPI counts match the rows in the database', async () => {
  await prisma.project.createMany({
    data: [{ name: 'A' }, { name: 'B' }, { name: 'C', isArchived: true }],
  });

  const res = await request(getApp())
    .get('/api/dashboard/summary?windowDays=7')
    .set('Authorization', admin);
  assert.equal(res.status, 200);

  const { kpis, auditTrend, recentAudit } = res.body.data;
  assert.equal(kpis.usersTotal, await prisma.user.count());
  assert.equal(kpis.rolesTotal, await prisma.role.count());
  assert.equal(auditTrend.length, 7);
  const trendSum = auditTrend.reduce((n: number, d: { count: number }) => n + d.count, 0);
  assert.equal(trendSum, kpis.auditTotalWindow);
  assert.equal(kpis.auditTotalWindow, await prisma.auditLog.count());
  assert.ok(recentAudit.length >= 1);
  assert.equal(kpis.projectsTotal, 2, 'archived projects are not counted');
});

test('db audit: the summary counts the whole filtered set, not one page', async () => {
  const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  await prisma.auditLog.createMany({
    data: [
      { action: 'LOGIN_FAILURE', entityType: 'Auth', requestId: 'r1' },
      { action: 'LOGIN_FAILURE', entityType: 'Auth', requestId: 'r2', createdAt: old },
      { action: 'USER_UPDATED', entityType: 'USER', requestId: 'r3', createdAt: old },
    ],
  });
  // beforeEach logged the admin in once: one LOGIN_SUCCESS row from just now.

  const all = await request(getApp()).get('/api/audit-logs/summary').set('Authorization', admin);
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.data, { total: 4, last24h: 2, failures: 2 });

  const failuresOnly = await request(getApp())
    .get('/api/audit-logs/summary?action=LOGIN_FAILURE&limit=1')
    .set('Authorization', admin);
  assert.deepEqual(failuresOnly.body.data, { total: 2, last24h: 1, failures: 2 });
});
