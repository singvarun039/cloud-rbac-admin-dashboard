// Success and conflict paths of the project endpoints the Projects page calls.
// Prisma and the audit log are stubbed; no database is used.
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

let app: Express;
let audits: Array<{ action: string; entityId?: string | null; meta?: any }>;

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

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'proj-1',
    name: 'Apollo',
    ownerId: 'user-1',
    isArchived: false,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

// The unique index on active project names, as the pg driver adapter reports it.
function nameTaken() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
    meta: {
      driverAdapterError: { cause: { constraint: { index: 'Project_name_active_ci_key' } } },
    },
  });
}

// --- list -------------------------------------------------------------------

test('projects list: search, ownerId and includeArchived map onto the query', async () => {
  const token = authAs(['projects.read']);
  let where: any;
  stubTransaction();
  stubPrisma('project', 'count', async () => 0);
  stubPrisma('project', 'findMany', async (args: any) => {
    where = args.where;
    return [];
  });

  await request(app)
    .get('/api/projects?search=apo&ownerId=user-2&includeArchived=true')
    .set('Authorization', token)
    .expect(200);
  assert.deepEqual(where, {
    name: { contains: 'apo', mode: 'insensitive' },
    ownerId: 'user-2',
  });

  await request(app).get('/api/projects').set('Authorization', token).expect(200);
  assert.deepEqual(where, { isArchived: false });
});

test('projects list: an unparseable includeArchived value returns 400', async () => {
  const token = authAs(['projects.read']);

  const res = await request(app)
    .get('/api/projects?includeArchived=maybe')
    .set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

// --- create -----------------------------------------------------------------

test('projects create: normalizes the name, stores the owner and audits it', async () => {
  const token = authAs(['projects.write']);
  let data: any;
  stubPrisma('project', 'create', async (args: any) => {
    data = args.data;
    return row({ name: args.data.name, ownerId: args.data.ownerId });
  });

  const res = await request(app)
    .post('/api/projects')
    .set('Authorization', token)
    .send({ name: '  Billing   Service ', ownerId: 'user-2' });

  assert.equal(res.status, 201);
  assert.deepEqual(data, { name: 'Billing Service', ownerId: 'user-2' });
  assert.equal(res.body.data.project.name, 'Billing Service');
  assert.deepEqual(
    audits.map((a) => [a.action, a.meta]),
    [['PROJECT_CREATED', { name: 'Billing Service', ownerId: 'user-2' }]]
  );
});

test('projects create: without an owner, no ownerId is stored or audited', async () => {
  const token = authAs(['projects.write']);
  let data: any;
  stubPrisma('project', 'create', async (args: any) => {
    data = args.data;
    return row({ ownerId: null });
  });

  await request(app)
    .post('/api/projects')
    .set('Authorization', token)
    .send({ name: 'Apollo' })
    .expect(201);

  assert.equal(data.ownerId, undefined);
  assert.deepEqual(audits[0].meta, { name: 'Apollo' });
});

test('projects create: a name taken through the partial index returns 409 and no audit', async () => {
  const token = authAs(['projects.write']);
  stubPrisma('project', 'create', async () => {
    throw nameTaken();
  });

  const res = await request(app).post('/api/projects').set('Authorization', token).send({
    name: 'apollo',
  });

  assert.equal(res.status, 409);
  assert.deepEqual(res.body.error, {
    code: 'CONFLICT',
    message: 'Project name already exists',
    details: { field: 'name' },
  });
  assert.deepEqual(audits, []);
});

// --- update -----------------------------------------------------------------

test('projects update: sends only the given fields and records the changes', async () => {
  const token = authAs(['projects.edit']);
  let data: any;
  stubPrisma('project', 'findFirst', async () => row());
  stubPrisma('project', 'update', async (args: any) => {
    data = args.data;
    return row(args.data);
  });

  const res = await request(app)
    .patch('/api/projects/proj-1')
    .set('Authorization', token)
    .send({ name: ' Apollo   2 ' });

  assert.equal(res.status, 200);
  assert.deepEqual(data, { name: 'Apollo 2' });
  assert.deepEqual(audits[0].meta, { changes: { name: { from: 'Apollo', to: 'Apollo 2' } } });
});

test('projects update: ownerId null clears the owner', async () => {
  const token = authAs(['projects.edit']);
  let data: any;
  stubPrisma('project', 'findFirst', async () => row());
  stubPrisma('project', 'update', async (args: any) => {
    data = args.data;
    return row(args.data);
  });

  const res = await request(app)
    .patch('/api/projects/proj-1')
    .set('Authorization', token)
    .send({ ownerId: null });

  assert.equal(res.status, 200);
  assert.deepEqual(data, { ownerId: null });
  assert.equal(res.body.data.project.ownerId, null);
  assert.deepEqual(audits[0].meta, { changes: { ownerId: { from: 'user-1', to: null } } });
});

test('projects update: an unchanged value is audited with no changes', async () => {
  const token = authAs(['projects.edit']);
  stubPrisma('project', 'findFirst', async () => row());
  stubPrisma('project', 'update', async () => row());

  await request(app)
    .patch('/api/projects/proj-1')
    .set('Authorization', token)
    .send({ name: 'Apollo' })
    .expect(200);

  assert.deepEqual(audits[0].meta, { changes: {} });
});

test('projects update: renaming onto a taken name returns 409', async () => {
  const token = authAs(['projects.edit']);
  stubPrisma('project', 'findFirst', async () => row());
  stubPrisma('project', 'update', async () => {
    throw nameTaken();
  });

  const res = await request(app)
    .patch('/api/projects/proj-1')
    .set('Authorization', token)
    .send({ name: 'Zeus' });

  assert.equal(res.status, 409);
  assert.equal(res.body.error.message, 'Project name already exists');
  assert.deepEqual(audits, []);
});

test('projects update: an empty-string ownerId is rejected (use null to clear)', async () => {
  const token = authAs(['projects.edit']);

  const res = await request(app)
    .patch('/api/projects/proj-1')
    .set('Authorization', token)
    .send({ ownerId: '' });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

// --- archive ----------------------------------------------------------------

test('projects archive: marks the project archived and audits its name and owner', async () => {
  const token = authAs(['projects.write']);
  let data: any;
  stubPrisma('project', 'findFirst', async () => ({ id: 'proj-1', name: 'Apollo', ownerId: null }));
  stubPrisma('project', 'update', async (args: any) => {
    data = args.data;
    return row({ isArchived: true, ownerId: null });
  });

  const res = await request(app).delete('/api/projects/proj-1').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, { success: true });
  assert.deepEqual(data, { isArchived: true });
  assert.deepEqual(
    audits.map((a) => [a.action, a.entityId, a.meta]),
    [['PROJECT_ARCHIVED', 'proj-1', { name: 'Apollo' }]]
  );
});
