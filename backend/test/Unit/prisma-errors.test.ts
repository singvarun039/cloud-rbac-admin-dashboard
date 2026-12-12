import test from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { isUniqueViolationOn, uniqueViolationTargets } from '../../src/utils/prismaErrors';

function known(code: string, meta: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError('boom', { code, clientVersion: 'test', meta });
}

test('uniqueViolationTargets: reads meta.target from the classic engine', () => {
  assert.deepEqual(uniqueViolationTargets(known('P2002', { target: ['name'] })), ['name']);
  assert.deepEqual(uniqueViolationTargets(known('P2002', { target: 'Role_name_key' })), [
    'Role_name_key',
  ]);
});

test('uniqueViolationTargets: reads the driver adapter constraint (index or fields)', () => {
  const byIndex = known('P2002', {
    driverAdapterError: { cause: { constraint: { index: 'Project_name_active_ci_key' } } },
  });
  assert.deepEqual(uniqueViolationTargets(byIndex), ['Project_name_active_ci_key']);

  const byFields = known('P2002', {
    driverAdapterError: { cause: { constraint: { fields: ['email'] } } },
  });
  assert.deepEqual(uniqueViolationTargets(byFields), ['email']);
});

test('uniqueViolationTargets: empty for other errors', () => {
  assert.deepEqual(uniqueViolationTargets(known('P2003', { target: ['name'] })), []);
  assert.deepEqual(uniqueViolationTargets(new Error('x')), []);
  assert.deepEqual(uniqueViolationTargets(known('P2002', {})), []);
});

test('isUniqueViolationOn: matches by field or by index name', () => {
  const adapter = known('P2002', {
    driverAdapterError: { cause: { constraint: { index: 'Role_name_key' } } },
  });
  assert.equal(isUniqueViolationOn(adapter, 'name', ['Role_name_key']), true);
  assert.equal(isUniqueViolationOn(adapter, 'name'), false);
  assert.equal(isUniqueViolationOn(known('P2002', { target: ['name'] }), 'name'), true);
  assert.equal(isUniqueViolationOn(known('P2002', { target: ['email'] }), 'name'), false);
});
