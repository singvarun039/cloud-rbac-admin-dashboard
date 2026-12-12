import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import type { Express } from 'express';
import { authAs, restorePrismaStubs, stubPrisma } from '../helpers/rbacTestUtils';

let app: Express;

test.before(async () => {
  const mod = await import('../../src/app');
  app = mod.createApp();
});

test.afterEach(() => {
  restorePrismaStubs();
});

// Stubs every query the dashboard summary can make and records which ran, so
// tests can assert that a section the caller can't see is never even queried.
function stubDashboardData() {
  const queried = new Set<string>();
  const createdAt = new Date('2026-01-02T03:04:05.000Z');

  stubPrisma('user', 'count', async () => (queried.add('users'), 12));
  stubPrisma('role', 'count', async () => (queried.add('roles'), 4));
  stubPrisma('project', 'count', async () => (queried.add('projects'), 7));
  stubPrisma('auditLog', 'count', async () => (queried.add('auditCount'), 30));
  stubPrisma(null, '$queryRaw', async () => (queried.add('auditTrend'), []));
  stubPrisma('auditLog', 'findMany', async () => {
    queried.add('recentAudit');
    return [
      {
        id: 'log-1',
        action: 'LOGIN_SUCCESS',
        entityType: 'User',
        entityId: 'user-9',
        actorUserId: 'user-9',
        createdAt,
        actor: { email: 'actor@example.com' },
      },
    ];
  });

  return queried;
}

test('dashboard rbac: GET /api/dashboard/summary without a token returns 401', async () => {
  const res = await request(app).get('/api/dashboard/summary');

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('dashboard rbac: a user with none of the read permissions gets 403', async () => {
  const token = authAs(['users.write', 'roles.edit']);
  const queried = stubDashboardData();

  const res = await request(app).get('/api/dashboard/summary').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
  assert.equal(queried.size, 0);
});

test('dashboard rbac: windowDays outside 1-90 returns 400 BAD_REQUEST', async () => {
  const token = authAs(['users.read']);

  const res = await request(app)
    .get('/api/dashboard/summary?windowDays=365')
    .set('Authorization', token);

  assert.equal(res.status, 400);
  // NOTE: this route uses BAD_REQUEST, while validate() middleware routes use
  // VALIDATION_ERROR. Pinned as current behavior; change both if unified.
  assert.equal(res.body.error.code, 'BAD_REQUEST');
});

test('dashboard rbac: projects.read alone sees only the projects KPI', async () => {
  const token = authAs(['projects.read']);
  const queried = stubDashboardData();

  const res = await request(app).get('/api/dashboard/summary').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.deepEqual(res.body.data.kpis, {
    usersTotal: null,
    rolesTotal: null,
    projectsTotal: 7,
    auditTotalWindow: null,
  });
  assert.deepEqual(res.body.data.auditTrend, []);
  assert.deepEqual(res.body.data.recentAudit, []);
  assert.deepEqual([...queried], ['projects']);
});

test('dashboard rbac: users.read alone does not expose audit activity', async () => {
  const token = authAs(['users.read']);
  const queried = stubDashboardData();

  const res = await request(app).get('/api/dashboard/summary').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(res.body.data.kpis.usersTotal, 12);
  assert.equal(res.body.data.kpis.auditTotalWindow, null);
  assert.deepEqual(res.body.data.recentAudit, []);
  assert.ok(!queried.has('recentAudit'));
  assert.ok(!queried.has('auditTrend'));
});

test('dashboard rbac: audit.read adds the audit trend and recent activity', async () => {
  const token = authAs(['audit.read']);
  const queried = stubDashboardData();

  const res = await request(app)
    .get('/api/dashboard/summary?windowDays=7')
    .set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(res.body.data.kpis.auditTotalWindow, 30);
  assert.equal(res.body.data.kpis.usersTotal, null);
  // One zero-filled entry per day in the window.
  assert.equal(res.body.data.auditTrend.length, 7);
  assert.deepEqual(res.body.data.recentAudit, [
    {
      id: 'log-1',
      action: 'LOGIN_SUCCESS',
      entityType: 'User',
      entityId: 'user-9',
      actorUserId: 'user-9',
      actorEmail: 'actor@example.com',
      createdAt: '2026-01-02T03:04:05.000Z',
    },
  ]);
  assert.ok(!queried.has('users'));
});

test('dashboard rbac: all read permissions return every section', async () => {
  const token = authAs(['users.read', 'roles.read', 'projects.read', 'audit.read']);
  stubDashboardData();

  const res = await request(app).get('/api/dashboard/summary').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.kpis, {
    usersTotal: 12,
    rolesTotal: 4,
    projectsTotal: 7,
    auditTotalWindow: 30,
  });
  assert.equal(res.body.data.auditTrend.length, 14);
});
