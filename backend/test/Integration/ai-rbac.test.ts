import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import type { Express } from 'express';
import { authAs, restorePrismaStubs, stubExport, stubPrisma } from '../helpers/rbacTestUtils';
import * as auditInsights from '../../src/services/auditInsights';
import * as roleRecommendations from '../../src/services/roleRecommendations';
import * as policySimulation from '../../src/services/policySimulation';
import * as aiAssistant from '../../src/services/aiAssistant.service';
import * as aiGovernance from '../../src/services/aiGovernance.service';

// Every AI service is stubbed: these tests never call OpenAI or a database.

let app: Express;
let aiAuditCalls: Array<Record<string, any>>;

test.before(async () => {
  const mod = await import('../../src/app');
  app = mod.createApp();
});

test.beforeEach(() => {
  aiAuditCalls = [];
  stubExport(aiGovernance, 'writeAiUsageAuditLog', async (input: Record<string, any>) => {
    aiAuditCalls.push(input);
  });
});

test.afterEach(() => {
  restorePrismaStubs();
});

// Fails the test if a service runs that the permission gate should have blocked.
function forbidService(mod: any, key: string) {
  stubExport(mod, key, async () => {
    throw new Error(`${key} must not run for this request`);
  });
}

// --- GET /api/ai/audit-insights (audit.read) -------------------------------

test('ai rbac: GET /api/ai/audit-insights without a token returns 401', async () => {
  const res = await request(app).get('/api/ai/audit-insights');

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('ai rbac: GET /api/ai/audit-insights without audit.read returns 403', async () => {
  const token = authAs(['users.read', 'roles.read']);
  forbidService(auditInsights, 'generateAuditInsights');

  const res = await request(app).get('/api/ai/audit-insights').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
  assert.equal(aiAuditCalls.length, 0);
});

test('ai rbac: GET /api/ai/audit-insights with an invalid windowDays returns 400', async () => {
  const token = authAs(['audit.read']);
  forbidService(auditInsights, 'generateAuditInsights');

  const res = await request(app)
    .get('/api/ai/audit-insights?windowDays=0')
    .set('Authorization', token);

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'BAD_REQUEST');
});

test('ai rbac: GET /api/ai/audit-insights with audit.read returns insights and audits usage', async () => {
  const token = authAs(['audit.read']);
  let windowArg: unknown;
  stubExport(auditInsights, 'generateAuditInsights', async (windowDays: number) => {
    windowArg = windowDays;
    return { windowDays, answer: 'All quiet.', analytics: { totalEvents: 0 } };
  });

  const res = await request(app)
    .get('/api/ai/audit-insights?windowDays=30')
    .set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(windowArg, 30);
  assert.equal(res.body.data.answer, 'All quiet.');
  assert.deepEqual(
    res.body.data.sources.map((s: { key: string }) => s.key),
    ['audit.aggregates']
  );
  assert.equal(aiAuditCalls.length, 1);
  assert.equal(aiAuditCalls[0].feature, 'audit-insights');
});

// --- GET /api/ai/role-recommendations (roles.read) -------------------------

test('ai rbac: GET /api/ai/role-recommendations without roles.read returns 403', async () => {
  const token = authAs(['audit.read']);
  forbidService(roleRecommendations, 'generateRoleRecommendations');

  const res = await request(app).get('/api/ai/role-recommendations').set('Authorization', token);

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('ai rbac: role recommendations exclude audit signals without audit.read', async () => {
  const token = authAs(['roles.read']);
  let input: any;
  stubExport(roleRecommendations, 'generateRoleRecommendations', async (arg: unknown) => {
    input = arg;
    return { windowDays: 14, answer: 'ok', analytics: {} };
  });

  const res = await request(app).get('/api/ai/role-recommendations').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.deepEqual(input, { windowDays: 14, includeAuditSignals: false });
  assert.deepEqual(
    res.body.data.sources.map((s: { key: string }) => s.key),
    ['roles.matrix']
  );
  assert.equal(aiAuditCalls[0].meta.roleAuditVisible, false);
});

test('ai rbac: role recommendations include audit signals with audit.read', async () => {
  const token = authAs(['roles.read', 'audit.read']);
  let input: any;
  stubExport(roleRecommendations, 'generateRoleRecommendations', async (arg: unknown) => {
    input = arg;
    return { windowDays: 14, answer: 'ok', analytics: {} };
  });

  const res = await request(app).get('/api/ai/role-recommendations').set('Authorization', token);

  assert.equal(res.status, 200);
  assert.equal(input.includeAuditSignals, true);
  assert.deepEqual(
    res.body.data.sources.map((s: { key: string }) => s.key),
    ['roles.matrix', 'roles.audit_signals']
  );
});

// --- POST /api/ai/policy-simulation (roles.write OR roles.edit) ------------

test('ai rbac: POST /api/ai/policy-simulation without a token returns 401', async () => {
  const res = await request(app)
    .post('/api/ai/policy-simulation')
    .send({ roleId: 'role-1', permissionKeys: ['users.read'] });

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('ai rbac: POST /api/ai/policy-simulation with only roles.read returns 403', async () => {
  const token = authAs(['roles.read']);
  forbidService(policySimulation, 'simulateRolePolicyChange');

  const res = await request(app)
    .post('/api/ai/policy-simulation')
    .set('Authorization', token)
    .send({ roleId: 'role-1', permissionKeys: ['users.read'] });

  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('ai rbac: POST /api/ai/policy-simulation rejects both keys and ids', async () => {
  const token = authAs(['roles.write']);
  forbidService(policySimulation, 'simulateRolePolicyChange');

  const res = await request(app)
    .post('/api/ai/policy-simulation')
    .set('Authorization', token)
    .send({ roleId: 'role-1', permissionKeys: ['users.read'], permissionIds: ['p1'] });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

test('ai rbac: POST /api/ai/policy-simulation works with roles.edit alone', async () => {
  const token = authAs(['roles.edit']);
  let input: any;
  stubExport(policySimulation, 'simulateRolePolicyChange', async (arg: unknown) => {
    input = arg;
    return { summary: 'No access changes.' };
  });

  const res = await request(app)
    .post('/api/ai/policy-simulation')
    .set('Authorization', token)
    .send({ roleId: 'role-1', permissionKeys: [' users.read ', 'roles.read'] });

  assert.equal(res.status, 200);
  assert.equal(res.body.data.summary, 'No access changes.');
  assert.deepEqual(input.permissionKeys, ['users.read', 'roles.read']);
  assert.equal(aiAuditCalls[0].entityId, 'role-1');
  assert.equal(aiAuditCalls[0].meta.proposedPermissionCount, 2);
});

// --- POST /api/ai/assistant (any authenticated user) -----------------------

test('ai rbac: POST /api/ai/assistant without a token returns 401', async () => {
  const res = await request(app).post('/api/ai/assistant').send({ prompt: 'How many users?' });

  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'UNAUTHORIZED');
});

test('ai rbac: POST /api/ai/assistant rejects a too-short prompt', async () => {
  const token = authAs([]);
  forbidService(aiAssistant, 'generateAdminAssistantReply');

  const res = await request(app)
    .post('/api/ai/assistant')
    .set('Authorization', token)
    .send({ prompt: 'hi' });

  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
});

// The assistant has no permission gate: any active user may call it. What
// keeps it safe is that the data handed to the model is filtered by the
// caller's permissions. These tests pin that filtering down.
test('ai rbac: assistant for a user with no permissions sends the model no data', async () => {
  const token = authAs([]);
  const queried: string[] = [];
  stubPrisma('user', 'count', async () => (queried.push('users'), 1));
  stubPrisma('role', 'count', async () => (queried.push('roles'), 1));
  stubPrisma('project', 'count', async () => (queried.push('projects'), 1));
  stubPrisma('auditLog', 'count', async () => (queried.push('audit'), 1));
  let context: any;
  stubExport(aiAssistant, 'generateAdminAssistantReply', async (ctx: unknown) => {
    context = ctx;
    return 'I cannot see any data for your account.';
  });

  const res = await request(app)
    .post('/api/ai/assistant')
    .set('Authorization', token)
    .send({ prompt: 'How many users are there?' });

  assert.equal(res.status, 200);
  assert.equal(res.body.data.answer, 'I cannot see any data for your account.');
  assert.deepEqual(queried, []);
  assert.deepEqual(context.summary.kpis, {
    usersTotal: null,
    rolesTotal: null,
    projectsTotal: null,
    auditTotalWindow: null,
  });
  assert.deepEqual(context.summary.recentAudit, []);
  assert.deepEqual(context.user.permissions, []);
});

test('ai rbac: assistant only sends the model sections the user may read', async () => {
  const token = authAs(['users.read']);
  stubPrisma('user', 'count', async () => 12);
  stubPrisma('role', 'count', async () => {
    throw new Error('roles must not be queried');
  });
  stubPrisma('auditLog', 'count', async () => {
    throw new Error('audit must not be queried');
  });
  let context: any;
  stubExport(aiAssistant, 'generateAdminAssistantReply', async (ctx: unknown) => {
    context = ctx;
    return 'There are 12 users.';
  });

  const res = await request(app)
    .post('/api/ai/assistant')
    .set('Authorization', token)
    .send({ prompt: 'How many users are there?' });

  assert.equal(res.status, 200);
  assert.equal(context.summary.kpis.usersTotal, 12);
  assert.equal(context.summary.kpis.rolesTotal, null);
  assert.equal(context.summary.kpis.auditTotalWindow, null);
  assert.equal(aiAuditCalls[0].feature, 'assistant');
});
