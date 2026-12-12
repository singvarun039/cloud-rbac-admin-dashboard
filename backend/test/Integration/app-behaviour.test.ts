import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import type { Express } from 'express';
import { authAs, restorePrismaStubs } from '../helpers/rbacTestUtils';

let app: Express;

test.before(async () => {
  const mod = await import('../../src/app');
  app = mod.createApp();
});

test.afterEach(() => {
  restorePrismaStubs();
});

// --- error envelope and request ids ---------------------------------------

test('app: unknown routes return the 404 error envelope, not Express HTML', async () => {
  const res = await request(app).get('/api/does-not-exist');

  assert.equal(res.status, 404);
  assert.match(res.headers['content-type'], /application\/json/);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'NOT_FOUND');
  assert.equal(res.body.error.message, 'Route not found: GET /api/does-not-exist');
});

test('app: every response carries an X-Request-Id matching the body requestId', async () => {
  const ok = await request(app).get('/api/health');
  const notFound = await request(app).get('/api/does-not-exist');
  const unauthorized = await request(app).get('/api/users');

  for (const res of [ok, notFound, unauthorized]) {
    assert.equal(typeof res.headers['x-request-id'], 'string');
  }
  assert.equal(notFound.body.requestId, notFound.headers['x-request-id']);
  assert.equal(unauthorized.body.requestId, unauthorized.headers['x-request-id']);
});

test('app: malformed JSON returns 400 without leaking parser details', async () => {
  const res = await request(app)
    .post('/api/auth/login')
    .set('Content-Type', 'application/json')
    .send('{"email":');

  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.error.code, 'BAD_REQUEST');
  assert.equal(res.body.error.message, 'Malformed JSON body');
  assert.ok(!JSON.stringify(res.body).includes('SyntaxError'));
  assert.equal(typeof res.body.requestId, 'string');
});

test('app: a JSON body over 1 MB returns 413', async () => {
  const res = await request(app)
    .post('/api/auth/login')
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(1_100_000) }));

  assert.equal(res.status, 413);
  assert.equal(res.body.error.code, 'PAYLOAD_TOO_LARGE');
});

// --- GET /api/auth/me -----------------------------------------------------

test('auth: GET /api/auth/me without a token returns 401', async () => {
  const res = await request(app).get('/api/auth/me');

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('auth: GET /api/auth/me returns the user and effective permissions', async () => {
  const token = authAs(['users.read', 'roles.read'], { userId: 'user-me' });

  const res = await request(app).get('/api/auth/me').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, {
    user: { id: 'user-me', email: 'tester@example.com', name: 'Test User' },
    permissions: ['roles.read', 'users.read'],
  });
});

test('auth: GET /api/auth/me for a deactivated user returns 401', async () => {
  const token = authAs(['users.read'], { isActive: false });

  const res = await request(app).get('/api/auth/me').set('Authorization', token);

  assert.equal(res.status, 401);
});

// --- legacy /users and /roles aliases (app.ts) -----------------------------

test('legacy aliases: /users and /roles require a token', async () => {
  const users = await request(app).get('/users');
  const roles = await request(app).get('/roles');

  assert.equal(users.status, 401);
  assert.equal(roles.status, 401);
});

test('legacy aliases: /users and /roles enforce the same permissions', async () => {
  const token = authAs(['projects.read']);

  const users = await request(app).get('/users').set('Authorization', token);
  const roles = await request(app).post('/roles').set('Authorization', token).send({ name: 'X1' });

  assert.equal(users.status, 403);
  assert.equal(roles.status, 403);
});
