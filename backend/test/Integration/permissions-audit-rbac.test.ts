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

// --- /api/health ----------------------------------------------------------

test('health: GET /api/health is public and returns 200', async () => {
  const res = await request(app).get('/api/health');

  assert.equal(res.status, 200);
});

// --- /api/permissions (permissions.read) ----------------------------------

test('permissions rbac: GET /api/permissions without a token returns 401', async () => {
  const res = await request(app).get('/api/permissions');

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('permissions rbac: GET /api/permissions without permissions.read returns 403', async () => {
  const token = authAs(['roles.read', 'roles.write']);

  const res = await request(app).get('/api/permissions').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('permissions rbac: GET /api/permissions with permissions.read returns the catalog', async () => {
  const token = authAs(['permissions.read']);
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  stubPrisma('permission', 'findMany', async () => [
    { id: 'p1', key: 'users.read', description: 'Read users', createdAt },
  ]);

  const res = await request(app).get('/api/permissions').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.permissions, [
    { id: 'p1', key: 'users.read', description: 'Read users', createdAt: createdAt.toISOString() },
  ]);
});

// --- /api/audit-logs (audit.read) -----------------------------------------

test('audit logs rbac: GET /api/audit-logs without a token returns 401', async () => {
  const res = await request(app).get('/api/audit-logs');

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('audit logs rbac: GET /api/audit-logs without audit.read returns 403', async () => {
  const token = authAs(['users.read', 'roles.read', 'projects.read']);

  const res = await request(app).get('/api/audit-logs').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('audit logs rbac: GET /api/audit-logs with an invalid date returns 400', async () => {
  const token = authAs(['audit.read']);

  const res = await request(app)
    .get('/api/audit-logs?dateFrom=not-a-date')
    .set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('audit logs rbac: GET /api/audit-logs maps filters and returns a page', async () => {
  const token = authAs(['audit.read']);
  const createdAt = new Date('2026-03-04T10:00:00.000Z');
  let findManyArgs: any;
  stubTransaction();
  stubPrisma('auditLog', 'count', async () => 1);
  stubPrisma('auditLog', 'findMany', async (args: unknown) => {
    findManyArgs = args;
    return [
      {
        id: 'log-1',
        actorUserId: 'user-9',
        actor: { id: 'user-9', email: 'actor@example.com', firstName: 'Ada', lastName: null },
        action: 'ROLE_ASSIGNED',
        entityType: 'Role',
        entityId: 'role-1',
        meta: null,
        requestId: 'req-1',
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        createdAt,
      },
    ];
  });

  const res = await request(app)
    .get('/api/audit-logs?action=ROLE_ASSIGNED&dateFrom=2026-03-01&dateTo=2026-03-04')
    .set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.meta, { page: 1, limit: 20, total: 1, hasNext: false });
  assert.deepEqual(res.body.data.items[0].actor, {
    id: 'user-9',
    email: 'actor@example.com',
    name: 'Ada',
  });
  assert.equal(findManyArgs.where.action, 'ROLE_ASSIGNED');
  // Date-only bounds become [start of dateFrom, start of the day after dateTo) in UTC.
  assert.equal(findManyArgs.where.createdAt.gte.toISOString(), '2026-03-01T00:00:00.000Z');
  assert.equal(findManyArgs.where.createdAt.lt.toISOString(), '2026-03-05T00:00:00.000Z');
});

// --- /api/audit-logs/summary (audit.read) ---------------------------------

test('audit summary rbac: GET /api/audit-logs/summary without audit.read returns 403', async () => {
  const token = authAs(['users.read']);

  const res = await request(app).get('/api/audit-logs/summary').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('audit summary: counts the filtered set, the last 24h and failures', async () => {
  const token = authAs(['audit.read']);
  const countArgs: any[] = [];
  stubTransaction();
  stubPrisma('auditLog', 'count', async (args: any) => {
    countArgs.push(args);
    return [40, 6, 3][countArgs.length - 1];
  });

  const res = await request(app)
    .get('/api/audit-logs/summary?action=LOGIN_FAILURE&page=4')
    .set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, { total: 40, last24h: 6, failures: 3 });
  // Every count keeps the list filters; page/limit play no part.
  assert.deepEqual(countArgs[0].where, { action: 'LOGIN_FAILURE' });
  assert.deepEqual(countArgs[1].where.AND[0], { action: 'LOGIN_FAILURE' });
  assert.ok(countArgs[1].where.AND[1].createdAt.gte instanceof Date);
  assert.deepEqual(countArgs[2].where.AND[1], { action: { contains: 'FAILURE' } });
});
