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

test('projects rbac: GET /api/projects without a token returns 401', async () => {
  const res = await request(app).get('/api/projects');

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('projects rbac: GET /api/projects without projects.read returns 403', async () => {
  const token = authAs(['users.read']);

  const res = await request(app).get('/api/projects').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('projects rbac: POST /api/projects with only projects.read returns 403', async () => {
  const token = authAs(['projects.read']);

  const res = await request(app)
    .post('/api/projects')
    .set('Authorization', token)
    .send({ name: 'Apollo' });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('projects rbac: DELETE /api/projects/:id with only projects.edit returns 403', async () => {
  const token = authAs(['projects.edit']);

  const res = await request(app).delete('/api/projects/proj-1').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('projects rbac: PATCH /api/projects/:id without write/edit returns 403', async () => {
  const token = authAs(['projects.read']);

  const res = await request(app)
    .patch('/api/projects/proj-1')
    .set('Authorization', token)
    .send({ name: 'Renamed' });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

// An invalid body proves the gate was passed (400, not 403) without a DB write.
test('projects rbac: PATCH /api/projects/:id passes the gate with projects.edit alone', async () => {
  const token = authAs(['projects.edit']);

  const res = await request(app).patch('/api/projects/proj-1').set('Authorization', token).send({});

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('projects rbac: POST /api/projects with an empty name returns 400', async () => {
  const token = authAs(['projects.write']);

  const res = await request(app)
    .post('/api/projects')
    .set('Authorization', token)
    .send({ name: '   ' });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('projects rbac: GET /api/projects with projects.read returns 200', async () => {
  const token = authAs(['projects.read']);
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  stubTransaction();
  stubPrisma('project', 'count', async () => 1);
  stubPrisma('project', 'findMany', async () => [
    {
      id: 'proj-1',
      name: 'Apollo',
      ownerId: null,
      isArchived: false,
      createdAt,
      updatedAt: createdAt,
    },
  ]);

  const res = await request(app).get('/api/projects').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(typeof res.body.requestId, 'string');
  assert.ok(JSON.stringify(res.body.data).includes('"proj-1"'));
});
