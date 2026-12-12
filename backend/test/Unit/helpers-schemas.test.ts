// Unit tests for small mapping helpers and the Zod schemas' normalization.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nameToFirstLast, userToApi } from '../../src/modules/users/users.helpers';
import { roleToApi } from '../../src/modules/roles/roles.helpers';
import { CreateUserBodySchema, UpdateUserBodySchema } from '../../src/validation/users.schema';
import { CreateRoleBodySchema } from '../../src/validation/roles.schema';
import { ListQuerySchema } from '../../src/validation/list.schema';
import { DashboardSummaryQuerySchema } from '../../src/validation/dashboard.schema';

// --- mapping helpers ------------------------------------------------------

test('nameToFirstLast: splits on the first space and collapses whitespace', () => {
  assert.deepEqual(nameToFirstLast('Ada'), { firstName: 'Ada', lastName: null });
  assert.deepEqual(nameToFirstLast('  Ada   King  Lovelace '), {
    firstName: 'Ada',
    lastName: 'King Lovelace',
  });
});

test('userToApi: derives name, status and primary role', () => {
  const createdAt = new Date('2026-01-01T00:00:00.000Z');

  assert.deepEqual(
    userToApi({
      id: 'u1',
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: null,
      isActive: false,
      createdAt,
      roles: [
        { role: { id: 'r1', name: 'ADMIN' } },
        { role: { id: 'r2', name: 'VIEWER' } },
      ],
    }),
    {
      id: 'u1',
      email: 'ada@example.com',
      name: 'Ada',
      status: 'INACTIVE',
      createdAt,
      roles: [
        { id: 'r1', name: 'ADMIN' },
        { id: 'r2', name: 'VIEWER' },
      ],
      roleId: 'r1',
      roleName: 'ADMIN',
    }
  );
});

test('userToApi: never exposes extra fields such as passwordHash', () => {
  const user = {
    id: 'u1',
    email: 'a@example.com',
    firstName: null,
    lastName: null,
    isActive: true,
    createdAt: new Date(),
    passwordHash: 'secret-hash',
  };

  const api = userToApi(user);

  assert.equal(api.name, null);
  assert.ok(!('passwordHash' in api));
});

test('roleToApi: flattens and sorts permissions', () => {
  const at = new Date();
  const api = roleToApi({
    id: 'r1',
    name: 'ADMIN',
    description: null,
    createdAt: at,
    updatedAt: at,
    permissions: [
      { permission: { id: 'p2', key: 'users.write' } },
      { permission: { id: 'p1', key: 'roles.read' } },
    ],
  });

  assert.deepEqual(api.permissions, [
    { id: 'p1', key: 'roles.read' },
    { id: 'p2', key: 'users.write' },
  ]);
  assert.ok(!('permissions' in roleToApi({ id: 'r', name: 'X', description: null, createdAt: at, updatedAt: at })));
});

// --- schemas --------------------------------------------------------------

test('CreateUserBodySchema: lowercases email and defaults status to ACTIVE', () => {
  const parsed = CreateUserBodySchema.parse({
    email: '  Ada@Example.COM ',
    password: 'longenough',
    name: ' Ada ',
  });

  assert.equal(parsed.email, 'ada@example.com');
  assert.equal(parsed.status, 'ACTIVE');
  assert.equal(parsed.name, 'Ada');
});

test('CreateUserBodySchema: rejects short passwords and unknown statuses', () => {
  assert.equal(
    CreateUserBodySchema.safeParse({ email: 'a@example.com', password: 'short', name: 'A' }).success,
    false
  );
  assert.equal(
    CreateUserBodySchema.safeParse({
      email: 'a@example.com',
      password: 'longenough',
      name: 'A',
      status: 'SUSPENDED',
    }).success,
    false
  );
});

test('UpdateUserBodySchema: requires at least one field', () => {
  assert.equal(UpdateUserBodySchema.safeParse({}).success, false);
  assert.equal(UpdateUserBodySchema.safeParse({ status: 'INACTIVE' }).success, true);
});

test('CreateRoleBodySchema: normalizes the name to uppercase single-spaced', () => {
  assert.equal(CreateRoleBodySchema.parse({ name: '  support   team ' }).name, 'SUPPORT TEAM');
  assert.equal(CreateRoleBodySchema.safeParse({ name: 'x' }).success, false);
  assert.equal(CreateRoleBodySchema.safeParse({ name: 'x'.repeat(65) }).success, false);
});

test('ListQuerySchema: coerces numbers, applies defaults and caps limit at 100', () => {
  assert.deepEqual(ListQuerySchema.parse({}), { page: 1, limit: 20 });
  assert.deepEqual(ListQuerySchema.parse({ page: '3', limit: '50' }), { page: 3, limit: 50 });
  assert.equal(ListQuerySchema.safeParse({ limit: '101' }).success, false);
  assert.equal(ListQuerySchema.safeParse({ page: '0' }).success, false);
});

test('DashboardSummaryQuerySchema: windowDays defaults to 14 and must be 1-90', () => {
  assert.equal(DashboardSummaryQuerySchema.parse({}).windowDays, 14);
  assert.equal(DashboardSummaryQuerySchema.safeParse({ windowDays: '91' }).success, false);
  assert.equal(DashboardSummaryQuerySchema.safeParse({ windowDays: '0' }).success, false);
});
