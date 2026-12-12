// Unit tests for the audit-log writers, the audit analytics post-processing,
// and the two AI orchestrators (audit insights, role recommendations).
// Prisma, fetch and env.OPENAI_API_KEY are stubbed; nothing leaves the process.
import '../../src/types/register';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request } from 'express';
import { env } from '../../src/config/env';
import * as logger from '../../src/lib/logger';
import { writeAuditLog } from '../../src/services/auditLog.service';
import { AI_DATA_SOURCES, writeAiUsageAuditLog } from '../../src/services/aiGovernance.service';
import { getAuditInsightsAnalytics } from '../../src/services/auditInsights/analytics';
import { generateAuditInsights } from '../../src/services/auditInsights';
import { generateRoleRecommendations } from '../../src/services/roleRecommendations';
import { utcDayRangeWindow } from '../../src/utils/dateWindow';
import { restorePrismaStubs, stubExport, stubPrisma } from '../helpers/rbacTestUtils';

test.beforeEach(() => {
  stubExport(env, 'OPENAI_API_KEY', '');
  stubExport(globalThis, 'fetch', async () => {
    throw new Error('fetch must be stubbed by the test');
  });
});

test.afterEach(() => {
  restorePrismaStubs();
});

function fakeReq(overrides: Record<string, unknown> = {}): Request {
  return {
    requestId: 'req-123',
    user: { id: 'actor-1', email: 'a@example.com', name: null, permissions: [] },
    ip: '10.0.0.9',
    get: (header: string) => (header.toLowerCase() === 'user-agent' ? 'unit-test' : undefined),
    ...overrides,
  } as unknown as Request;
}

function stubOpenAi(response: { ok?: boolean; json?: unknown } | Error) {
  stubExport(env, 'OPENAI_API_KEY', 'sk-test');
  stubExport(globalThis, 'fetch', async () => {
    if (response instanceof Error) throw response;
    return { ok: response.ok ?? true, json: async () => response.json, text: async () => '' };
  });
}

// --- writeAuditLog --------------------------------------------------------

test('writeAuditLog: stores request context and falls back to req.user as actor', async () => {
  let data: any;
  stubPrisma('auditLog', 'create', async (args: any) => {
    data = args.data;
    return {};
  });

  await writeAuditLog({ req: fakeReq(), action: 'ROLE_CREATED', entityType: 'ROLE', entityId: 'r1' });

  assert.deepEqual(data, {
    action: 'ROLE_CREATED',
    entityType: 'ROLE',
    entityId: 'r1',
    actorUserId: 'actor-1',
    meta: {},
    requestId: 'req-123',
    ipAddress: '10.0.0.9',
    userAgent: 'unit-test',
  });
});

test('writeAuditLog: an explicit actorUserId wins; anonymous requests store nulls', async () => {
  const rows: any[] = [];
  stubPrisma('auditLog', 'create', async (args: any) => {
    rows.push(args.data);
    return {};
  });

  await writeAuditLog({ req: fakeReq(), action: 'X', entityType: 'Y', actorUserId: 'explicit-9' });
  await writeAuditLog({
    req: fakeReq({ user: undefined, requestId: undefined, ip: undefined, get: () => undefined }),
    action: 'LOGIN_FAILURE',
    entityType: 'AUTH',
  });

  assert.equal(rows[0].actorUserId, 'explicit-9');
  assert.equal(rows[1].actorUserId, null);
  assert.equal(rows[1].entityId, null);
  assert.equal(rows[1].requestId, 'unknown');
  assert.equal(rows[1].ipAddress, null);
  assert.equal(rows[1].userAgent, null);
});

test('writeAuditLog: never throws when the write fails, and logs the failure', async () => {
  const logged: Array<{ level: string; message: string; extra: any }> = [];
  stubPrisma('auditLog', 'create', async () => {
    throw new Error('connection lost');
  });
  stubExport(logger, 'logWithReq', (_req: unknown, level: string, message: string, extra: any) => {
    logged.push({ level, message, extra });
  });

  await assert.doesNotReject(
    writeAuditLog({ req: fakeReq(), action: 'USER_DELETED', entityType: 'USER', entityId: 'u9' })
  );

  assert.equal(logged.length, 1);
  assert.equal(logged[0].level, 'error');
  assert.equal(logged[0].message, 'audit_write_failed');
  assert.equal(logged[0].extra.action, 'USER_DELETED');
  assert.equal(logged[0].extra.errorMessage, 'connection lost');
});

test('writeAiUsageAuditLog: records feature, model and data source keys', async () => {
  let data: any;
  stubPrisma('auditLog', 'create', async (args: any) => {
    data = args.data;
    return {};
  });

  await writeAiUsageAuditLog({
    req: fakeReq(),
    feature: 'policy-simulation',
    model: 'openai',
    dataSources: [AI_DATA_SOURCES.roleMatrix, AI_DATA_SOURCES.policySurfaceMap],
    entityId: 'role-1',
    meta: { proposedPermissionCount: 3 },
  });

  assert.equal(data.action, 'AI_FEATURE_USED');
  assert.equal(data.entityType, 'AI_FEATURE');
  assert.equal(data.entityId, 'role-1');
  assert.deepEqual(data.meta, {
    feature: 'policy-simulation',
    model: 'openai',
    dataSources: ['roles.matrix', 'policy.surface_map'],
    proposedPermissionCount: 3,
  });
});

test('writeAiUsageAuditLog: entityId defaults to the feature name', async () => {
  let data: any;
  stubPrisma('auditLog', 'create', async (args: any) => {
    data = args.data;
    return {};
  });

  await writeAiUsageAuditLog({ req: fakeReq(), feature: 'assistant', model: 'openai', dataSources: [] });

  assert.equal(data.entityId, 'assistant');
});

// --- getAuditInsightsAnalytics --------------------------------------------

// Answers each raw query by recognising its SQL, and records failure counts.
function stubAuditQueries(rows: {
  trend?: Array<{ date: string; count: number }>;
  actions?: Array<{ label: string | null; count: number }>;
  actors?: Array<{ label: string | null; count: number }>;
  failures?: unknown[];
  total?: number;
  failureTotal?: number;
}) {
  const countCalls: any[] = [];
  stubPrisma(null, '$queryRaw', async (strings: TemplateStringsArray) => {
    const sql = strings.join('?');
    if (sql.includes('LIKE')) return rows.failures ?? [];
    if (sql.includes('COALESCE')) return rows.actors ?? [];
    if (sql.includes('"action" AS label')) return rows.actions ?? [];
    return rows.trend ?? [];
  });
  stubPrisma('auditLog', 'count', async (args: any) => {
    countCalls.push(args);
    return args.where.action ? rows.failureTotal ?? 0 : rows.total ?? 0;
  });
  return countCalls;
}

test('getAuditInsightsAnalytics: zero-fills the trend and computes peak and baseline', async () => {
  const { dates } = utcDayRangeWindow(4);
  stubAuditQueries({
    trend: [
      { date: dates[1], count: 6 },
      { date: dates[3], count: 3 },
    ],
    actions: [{ label: 'LOGIN_SUCCESS', count: 7 }, { label: null, count: 2 }],
    actors: [{ label: 'ada@example.com', count: 9 }],
    total: 9,
  });

  const result = await getAuditInsightsAnalytics(4);

  assert.deepEqual(result.trend, [
    { date: dates[0], count: 0 },
    { date: dates[1], count: 6 },
    { date: dates[2], count: 0 },
    { date: dates[3], count: 3 },
  ]);
  assert.deepEqual(result.peakDay, { date: dates[1], count: 6 });
  assert.deepEqual(result.latestDay, { date: dates[3], count: 3 });
  // Prior days 0, 6, 0 -> average 2.
  assert.deepEqual(result.latestVsBaseline, { latestCount: 3, priorAverage: 2 });
  assert.deepEqual(result.topActions, [
    { action: 'LOGIN_SUCCESS', count: 7 },
    { action: 'unknown', count: 2 },
  ]);
  assert.deepEqual(result.topActors, [{ actor: 'ada@example.com', count: 9 }]);
  assert.equal(result.totalEvents, 9);
});

test('getAuditInsightsAnalytics: skips the failure count when there are no failures', async () => {
  const countCalls = stubAuditQueries({ total: 5, failureTotal: 99 });

  const result = await getAuditInsightsAnalytics(7);

  assert.equal(result.totalFailures, 0);
  assert.equal(countCalls.length, 1);
});

test('getAuditInsightsAnalytics: counts all failures in the window when some exist', async () => {
  const countCalls = stubAuditQueries({ failures: [{ id: 'f1' }], total: 5, failureTotal: 12 });

  const result = await getAuditInsightsAnalytics(7);

  assert.equal(result.totalFailures, 12);
  assert.equal(countCalls[1].where.action.contains, 'FAILURE');
});

// --- generateAuditInsights ------------------------------------------------

test('generateAuditInsights: 503 before any query when AI is not configured', async () => {
  stubPrisma(null, '$queryRaw', async () => {
    throw new Error('must not query');
  });

  await assert.rejects(generateAuditInsights(14), (err: any) => err.status === 503);
});

test('generateAuditInsights: uses the AI answer, or the fallback when it is unusable', async () => {
  stubAuditQueries({ total: 4 });

  stubOpenAi({ json: { output_text: 'Summary: Quiet fortnight.' } });
  const good = await generateAuditInsights(14);
  assert.equal(good.answer, 'Summary: Quiet fortnight.');
  assert.equal(good.analytics.totalEvents, 4);

  stubOpenAi({ json: { output_text: 'no summary header here' } });
  const fallback = await generateAuditInsights(14);
  assert.match(fallback.answer, /^Summary: The dashboard recorded 4 audit event\(s\)/);
});

test('generateAuditInsights: 502 when the provider fails', async () => {
  stubAuditQueries({});

  stubOpenAi(new Error('timeout'));
  await assert.rejects(generateAuditInsights(14), (err: any) => err.status === 502);

  stubOpenAi({ ok: false });
  await assert.rejects(generateAuditInsights(14), (err: any) => err.status === 502);
});

// --- generateRoleRecommendations ------------------------------------------

function stubRoles() {
  stubPrisma('role', 'findMany', async () => [
    { id: '1', name: 'ADMIN', description: null, permissions: [{ permission: { key: 'a' } }, { permission: { key: 'b' } }] },
    { id: '2', name: 'EDITOR', description: null, permissions: [{ permission: { key: 'a' } }] },
    { id: '3', name: 'EMPTY', description: null, permissions: [] },
  ]);
}

test('generateRoleRecommendations: computes the role analytics', async () => {
  stubRoles();
  stubOpenAi({ json: { output_text: 'Summary: Tidy up EMPTY.' } });

  const result = await generateRoleRecommendations({ windowDays: 14, includeAuditSignals: false });

  assert.equal(result.answer, 'Summary: Tidy up EMPTY.');
  assert.equal(result.analytics.totalRoles, 3);
  assert.equal(result.analytics.totalDistinctPermissions, 2);
  assert.deepEqual(result.analytics.rolesWithNoPermissions, ['EMPTY']);
  assert.deepEqual(result.analytics.broadestRoles[0], { role: 'ADMIN', permissionCount: 2 });
  assert.equal(result.analytics.overlapPairs[0].roleB, 'EDITOR');
});

test('generateRoleRecommendations: never queries or sends audit data without audit access', async () => {
  stubRoles();
  stubPrisma(null, '$queryRaw', async () => {
    throw new Error('audit signals must not be queried');
  });
  let sentBody = '';
  stubExport(env, 'OPENAI_API_KEY', 'sk-test');
  stubExport(globalThis, 'fetch', async (_url: string, init: { body: string }) => {
    sentBody = init.body;
    return { ok: true, json: async () => ({ output_text: 'Summary: ok' }), text: async () => '' };
  });

  const result = await generateRoleRecommendations({ windowDays: 14, includeAuditSignals: false });

  assert.deepEqual(result.analytics.auditSignals, []);
  assert.equal(result.analytics.roleAuditVisible, false);
  assert.match(JSON.parse(sentBody).instructions, /Audit behavior is not available to this caller/);
});

test('generateRoleRecommendations: includes audit signals when allowed', async () => {
  // One role only: the fallback keeps 3 recommendations, so with empty roles and
  // overlaps present the audit line would be cut off.
  stubPrisma('role', 'findMany', async () => [
    { id: '1', name: 'ADMIN', description: null, permissions: [{ permission: { key: 'a' } }] },
  ]);
  stubPrisma(null, '$queryRaw', async () => [{ action: 'ROLE_UPDATED', count: 4 }]);
  stubOpenAi({ json: { output_text: '' } });

  const result = await generateRoleRecommendations({ windowDays: 14, includeAuditSignals: true });

  assert.deepEqual(result.analytics.auditSignals, [{ action: 'ROLE_UPDATED', count: 4 }]);
  // Empty AI output falls back to the deterministic recommendations.
  assert.match(result.answer, /ROLE_UPDATED audit activity/);
});
