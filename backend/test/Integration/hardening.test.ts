import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import type { Express } from 'express';
import { requirePermission } from '../../src/middlewares/requirePermission';
import { AppError } from '../../src/errors/AppError';

let app: Express;

test.before(async () => {
  // A limit of 1 lets the test exhaust the window with a request that fails
  // validation, so no DB-backed login is needed. (A limit of 0 blocks every
  // request in express-rate-limit v7 but triggers its WRN_ERL_MAX_ZERO warning.)
  process.env.AUTH_LOGIN_RATE_LIMIT_MAX = '1';
  process.env.AUTH_REFRESH_RATE_LIMIT_MAX = '1';

  const mod = await import('../../src/app');
  app = mod.createApp();
});

test('rate limit: /api/auth/login returns 429 envelope with requestId', async () => {
  // The limiter runs before body validation, so this 400 still uses up the window.
  const first = await request(app)
    .post('/api/auth/login')
    .set('Origin', 'http://localhost:5173')
    .send({ email: 'user@example.com', password: '' });
  assert.equal(first.status, 400);

  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', 'http://localhost:5173')
    .send({ email: 'user@example.com', password: 'bad' });

  assert.equal(res.status, 429);
  assert.equal(res.headers['content-type']?.includes('application/json'), true);

  assert.equal(res.body.ok, false);
  assert.equal(res.body.error?.code, 'RATE_LIMITED');
  assert.equal(typeof res.body.requestId, 'string');
  assert.equal(res.body.requestId.length > 0, true);
});

test('cors: OPTIONS preflight succeeds for allowed origin', async () => {
  const origin = 'http://localhost:5173';

  const res = await request(app)
    .options('/api/auth/login')
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'Content-Type, Authorization, X-Request-Id');

  assert.ok(res.status === 204 || res.status === 200);
  assert.equal(res.headers['access-control-allow-origin'], origin);

  const allowMethods = String(res.headers['access-control-allow-methods'] ?? '');
  assert.ok(allowMethods.includes('POST'));

  const allowHeaders = String(res.headers['access-control-allow-headers'] ?? '').toLowerCase();
  assert.ok(allowHeaders.includes('authorization'));
  assert.ok(allowHeaders.includes('content-type'));
  assert.ok(allowHeaders.includes('x-request-id'));

  // Refresh token is in body; credentials should not be enabled.
  assert.equal(res.headers['access-control-allow-credentials'], undefined);
});

test('security headers: baseline helmet headers present', async () => {
  const res = await request(app).get('/api/health');

  assert.equal(res.status, 200);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');

  // Safest for APIs.
  assert.equal(res.headers['x-frame-options'], 'DENY');
});

test('rbac: requirePermission accepts array (OR)', () => {
  let nextCalled = false;

  const mw = requirePermission(['roles.write', 'roles.edit']);
  mw({ user: { permissions: ['roles.edit'] } } as any, {} as any, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
});

test('rbac: requirePermission array throws FORBIDDEN when none match', () => {
  const mw = requirePermission(['users.write', 'users.edit']);
  try {
    mw({ user: { permissions: ['users.read'] } } as any, {} as any, () => {});
    assert.fail('Expected middleware to throw');
  } catch (err) {
    assert.ok(err instanceof AppError);
    assert.equal(err.status, 403);
    assert.equal(err.code, 'FORBIDDEN');
  }
});

test('rbac: requirePermission preserves single-key behavior', () => {
  let nextCalled = false;
  const mw = requirePermission('projects.read');
  mw({ user: { permissions: ['projects.read'] } } as any, {} as any, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true);
});

test('rbac: requirePermission throws UNAUTHORIZED when req.user missing', () => {
  const mw = requirePermission('users.read');
  try {
    mw({} as any, {} as any, () => {});
    assert.fail('Expected middleware to throw');
  } catch (err) {
    assert.ok(err instanceof AppError);
    assert.equal(err.status, 401);
    assert.equal(err.code, 'UNAUTHORIZED');
  }
});
