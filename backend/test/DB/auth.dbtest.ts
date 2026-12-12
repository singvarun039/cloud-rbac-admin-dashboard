import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { hashRefreshToken } from '../../src/utils/refreshToken';
import { prisma, getApp, resetDb, seedBase, login, PASSWORD, type Seed } from './dbTestUtils';

let seed: Seed;

test.beforeEach(async () => {
  await resetDb();
  seed = await seedBase();
});

test.after(async () => {
  await prisma.$disconnect();
});

test('db auth: login stores a session with only the refresh token hash', async () => {
  const res = await request(getApp())
    .post('/api/auth/login')
    .set('User-Agent', 'db-suite')
    .send({ email: 'ADMIN@rbac.test ', password: PASSWORD });

  assert.equal(res.status, 200);
  assert.equal(res.body.data.user.id, seed.users.admin.id);

  const sessions = await prisma.session.findMany({ where: { userId: seed.users.admin.id } });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].refreshTokenHash, hashRefreshToken(res.body.data.refreshToken));
  assert.notEqual(sessions[0].refreshTokenHash, res.body.data.refreshToken);
  assert.equal(sessions[0].userAgent, 'db-suite');
  assert.equal(sessions[0].revokedAt, null);
  assert.ok(sessions[0].expiresAt > new Date());

  const audit = await prisma.auditLog.findFirst({ where: { action: 'LOGIN_SUCCESS' } });
  assert.equal(audit?.actorUserId, seed.users.admin.id);
  assert.equal(audit?.requestId, res.body.requestId);
});

test('db auth: wrong password returns 401, creates no session and audits the failure', async () => {
  const res = await request(getApp())
    .post('/api/auth/login')
    .send({ email: seed.users.admin.email, password: 'wrong-password' });

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'AUTH_INVALID_CREDENTIALS');
  assert.equal(await prisma.session.count(), 0);

  const audit = await prisma.auditLog.findFirst({ where: { action: 'LOGIN_FAILURE' } });
  assert.equal(audit?.actorUserId, null);
  assert.deepEqual(audit?.meta, { email: seed.users.admin.email });
});

test('db auth: an inactive user cannot log in', async () => {
  await prisma.user.update({ where: { id: seed.users.viewer.id }, data: { isActive: false } });
  const res = await request(getApp())
    .post('/api/auth/login')
    .send({ email: seed.users.viewer.email, password: PASSWORD });
  assert.equal(res.status, 401);
});

test('db auth: /me returns the permissions stored in the database', async () => {
  const { accessToken } = await login(seed.users.editor.email);
  const res = await request(getApp())
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${accessToken}`);

  assert.equal(res.status, 200);
  assert.equal(res.body.data.user.name, 'Editor Tester');
  assert.deepEqual(
    res.body.data.permissions,
    [
      'audit.read',
      'permissions.read',
      'projects.read',
      'projects.edit',
      'roles.read',
      'users.edit',
      'users.read',
    ].sort()
  );
});

test('db auth: refresh rotates the session and the old token is single-use', async () => {
  const first = await login(seed.users.admin.email);

  const refreshed = await request(getApp())
    .post('/api/auth/refresh')
    .send({ refreshToken: first.refreshToken });
  assert.equal(refreshed.status, 200);
  const second = refreshed.body.data;
  assert.notEqual(second.refreshToken, first.refreshToken);

  const oldSession = await prisma.session.findUnique({
    where: { refreshTokenHash: hashRefreshToken(first.refreshToken) },
  });
  const newSession = await prisma.session.findUnique({
    where: { refreshTokenHash: hashRefreshToken(second.refreshToken) },
  });
  assert.ok(oldSession?.revokedAt, 'old session is revoked');
  assert.equal(oldSession?.replacedBySessionId, newSession?.id);
  assert.equal(newSession?.revokedAt, null);

  const reuse = await request(getApp())
    .post('/api/auth/refresh')
    .send({ refreshToken: first.refreshToken });
  assert.equal(reuse.status, 401);

  const again = await request(getApp())
    .post('/api/auth/refresh')
    .send({ refreshToken: second.refreshToken });
  assert.equal(again.status, 200);
});

test('db auth: concurrent refreshes with one token produce exactly one winner', async () => {
  const { refreshToken } = await login(seed.users.admin.email);
  const results = await Promise.all(
    Array.from({ length: 5 }, () =>
      request(getApp()).post('/api/auth/refresh').send({ refreshToken })
    )
  );
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 401, 401, 401, 401]);
  assert.equal(await prisma.session.count({ where: { revokedAt: null } }), 1);
});

test('db auth: logout revokes the session so the refresh token stops working', async () => {
  const { refreshToken } = await login(seed.users.admin.email);

  const out = await request(getApp()).post('/api/auth/logout').send({ refreshToken });
  assert.equal(out.status, 200);

  const session = await prisma.session.findUnique({
    where: { refreshTokenHash: hashRefreshToken(refreshToken) },
  });
  assert.ok(session?.revokedAt);

  const res = await request(getApp()).post('/api/auth/refresh').send({ refreshToken });
  assert.equal(res.status, 401);
});
