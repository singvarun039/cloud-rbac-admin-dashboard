// Unit tests for the AI services' own logic. OpenAI is never called: fetch and
// env.OPENAI_API_KEY are stubbed per test, and Prisma is stubbed where needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { env } from '../../src/config/env';
import {
  extractOpenAiResponseText,
  summarizeOpenAiPayload,
} from '../../src/services/openaiResponseText.service';
import { computeOverlapPairs } from '../../src/services/roleRecommendations/analytics';
import {
  buildDeterministicRoleRecommendations,
  isUsableRoleRecommendationAnswer,
} from '../../src/services/roleRecommendations/deterministic';
import {
  buildDeterministicAuditInsights,
  isUsableAuditInsightsAnswer,
  type AuditInsightsContext,
} from '../../src/services/auditInsights/deterministic';
import { APP_ACCESS_SURFACES, hasAnyPermission } from '../../src/services/policySimulation/surfaces';
import { generateSimulationSummary } from '../../src/services/policySimulation/summary';
import { simulateRolePolicyChange } from '../../src/services/policySimulation';
import { generateAdminAssistantReply } from '../../src/services/aiAssistant.service';
import { restorePrismaStubs, stubExport, stubPrisma } from '../helpers/rbacTestUtils';

test.beforeEach(() => {
  // Default: AI not configured and no network. Tests opt in explicitly.
  stubExport(env, 'OPENAI_API_KEY', '');
  stubExport(globalThis, 'fetch', async () => {
    throw new Error('fetch must be stubbed by the test');
  });
});

test.afterEach(() => {
  restorePrismaStubs();
});

function stubOpenAi(response: { ok?: boolean; json?: unknown; text?: string } | Error) {
  stubExport(env, 'OPENAI_API_KEY', 'sk-test');
  stubExport(globalThis, 'fetch', async () => {
    if (response instanceof Error) throw response;
    return {
      ok: response.ok ?? true,
      json: async () => response.json,
      text: async () => response.text ?? '',
    };
  });
}

// --- extractOpenAiResponseText --------------------------------------------

test('extractOpenAiResponseText: prefers top-level output_text', () => {
  assert.equal(extractOpenAiResponseText({ output_text: '  Hello  ', output: [] }), 'Hello');
});

test('extractOpenAiResponseText: joins message content parts and drops duplicates', () => {
  const payload = {
    output: [
      { type: 'reasoning', summary: [] },
      {
        type: 'message',
        content: [
          { type: 'output_text', text: 'First' },
          { type: 'output_text', text: { value: 'Second' } },
          { type: 'output_text', text: 'First' },
          { type: 'image', text: 'ignored' },
        ],
      },
    ],
  };

  assert.equal(extractOpenAiResponseText(payload), 'First\n\nSecond');
});

test('extractOpenAiResponseText: returns refusals', () => {
  assert.equal(
    extractOpenAiResponseText({ output: [{ type: 'refusal', refusal: 'I cannot help.' }] }),
    'I cannot help.'
  );
  assert.equal(extractOpenAiResponseText({ refusal: 'No.' }), 'No.');
});

test('extractOpenAiResponseText: returns an empty string for unusable payloads', () => {
  for (const payload of [null, undefined, 'text', 42, {}, { output: 'nope' }, { output_text: '   ' }]) {
    assert.equal(extractOpenAiResponseText(payload), '');
  }
});

test('summarizeOpenAiPayload: truncates large payloads and survives bad input', () => {
  const big = summarizeOpenAiPayload({ text: 'x'.repeat(5000) });
  assert.equal(big.length, 1503);
  assert.ok(big.endsWith('...'));

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(summarizeOpenAiPayload(circular), 'unserializable-payload');
  assert.equal(summarizeOpenAiPayload(undefined), 'empty-json');
});

// --- role overlap ---------------------------------------------------------

test('computeOverlapPairs: finds shared permissions, sorted by overlap, top 5 only', () => {
  const role = (name: string, permissions: string[]) => ({ id: name, name, description: null, permissions });
  const pairs = computeOverlapPairs([
    role('ADMIN', ['a', 'b', 'c', 'd']),
    role('EDITOR', ['a', 'b', 'c']),
    role('VIEWER', ['a']),
    role('ISOLATED', ['z']),
  ]);

  assert.deepEqual(pairs[0], {
    roleA: 'ADMIN',
    roleB: 'EDITOR',
    sharedPermissions: ['a', 'b', 'c'],
    overlapCount: 3,
  });
  assert.ok(pairs.every((p) => p.roleA !== 'ISOLATED' && p.roleB !== 'ISOLATED'));
  assert.ok(pairs.every((p, i) => i === 0 || pairs[i - 1].overlapCount >= p.overlapCount));

  const many = computeOverlapPairs(
    Array.from({ length: 6 }, (_, i) => role(`R${i}`, ['shared']))
  );
  assert.equal(many.length, 5);
});

// --- policy simulation ----------------------------------------------------

test('hasAnyPermission: true when any required key is present', () => {
  assert.equal(hasAnyPermission(new Set(['users.edit']), ['users.write', 'users.edit']), true);
  assert.equal(hasAnyPermission(new Set(['users.read']), ['users.write', 'users.edit']), false);
  assert.equal(hasAnyPermission(new Set(['users.read']), []), false);
});

test('APP_ACCESS_SURFACES: keys are unique and every surface requires a permission', () => {
  const keys = APP_ACCESS_SURFACES.map((s) => s.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const surface of APP_ACCESS_SURFACES) {
    assert.ok(surface.requiredAnyOf.length > 0, `${surface.key} has no required permission`);
    for (const key of surface.requiredAnyOf) assert.match(key, /^[a-z]+\.[a-z]+$/);
  }
});

function stubRole(currentKeys: string[], knownKeys: string[]) {
  stubPrisma('role', 'findUnique', async () => ({
    id: 'role-1',
    name: 'SUPPORT',
    description: null,
    permissions: currentKeys.map((key) => ({ permission: { id: `id-${key}`, key } })),
  }));
  stubPrisma('permission', 'findMany', async (args: any) =>
    knownKeys
      .filter((k) => args.where.key?.in.includes(k) || args.where.id?.in.includes(`id-${k}`))
      .map((key) => ({ id: `id-${key}`, key }))
  );
}

test('simulateRolePolicyChange: classifies lost, gained and unchanged access', async () => {
  stubRole(['users.read', 'users.write'], ['users.read', 'users.write', 'roles.read']);

  const result = await simulateRolePolicyChange({
    roleId: 'role-1',
    permissionKeys: ['users.read', 'roles.read'],
  });

  assert.deepEqual(result.removedPermissionKeys, ['users.write']);
  assert.deepEqual(result.addedPermissionKeys, ['roles.read']);
  const keys = (list: Array<{ key: string }>) => list.map((s) => s.key).sort();
  assert.deepEqual(keys(result.impacts.losingAccess), ['api.users.create', 'api.users.edit']);
  assert.deepEqual(keys(result.impacts.gainingAccess), ['api.roles.list', 'page.roles']);
  assert.deepEqual(keys(result.impacts.unchangedAccessible), ['api.users.list', 'page.users']);
  // AI is not configured here, so the deterministic summary is used.
  assert.match(result.summary, /^Simulation for role SUPPORT: 1 permissions removed, 1 added\./);
});

test('simulateRolePolicyChange: unknown permission keys are rejected', async () => {
  stubRole(['users.read'], ['users.read']);

  await assert.rejects(
    simulateRolePolicyChange({ roleId: 'role-1', permissionKeys: ['users.read', 'users.fly'] }),
    (err: any) => err.status === 400 && err.details.invalidPermissionKeys[0] === 'users.fly'
  );
});

test('simulateRolePolicyChange: a missing role is a 404', async () => {
  stubPrisma('role', 'findUnique', async () => null);

  await assert.rejects(
    simulateRolePolicyChange({ roleId: 'ghost', permissionKeys: [] }),
    (err: any) => err.status === 404
  );
});

test('simulateRolePolicyChange: an empty proposal removes all access', async () => {
  stubRole(['users.read'], ['users.read']);

  const result = await simulateRolePolicyChange({ roleId: 'role-1', permissionKeys: [] });

  assert.deepEqual(result.proposedPermissionKeys, []);
  assert.deepEqual(result.removedPermissionKeys, ['users.read']);
  assert.equal(result.impacts.unchangedAccessible.length, 0);
  assert.ok(result.impacts.losingAccess.length > 0);
});

const summaryInput = {
  roleName: 'SUPPORT',
  currentPermissionKeys: ['users.read'],
  proposedPermissionKeys: [],
  removedPermissionKeys: ['users.read'],
  addedPermissionKeys: [],
  losingAccess: [{ kind: 'page' as const, key: 'page.users', label: 'Users page', description: '', requiredAnyOf: ['users.read'] }],
  gainingAccess: [],
};

test('generateSimulationSummary: uses the AI answer when it is usable', async () => {
  stubOpenAi({ json: { output_text: 'Impact: support loses the users page.' } });

  assert.equal(await generateSimulationSummary(summaryInput), 'Impact: support loses the users page.');
});

test('generateSimulationSummary: falls back when AI fails or returns a template', async () => {
  const fallback =
    'Simulation for role SUPPORT: 1 permissions removed, 0 added. This role would lose access to 1 surfaces, including Users page. No newly accessible modeled surfaces were detected.';

  stubOpenAi(new Error('network down'));
  assert.equal(await generateSimulationSummary(summaryInput), fallback);

  stubOpenAi({ ok: false });
  assert.equal(await generateSimulationSummary(summaryInput), fallback);

  stubOpenAi({ json: { output_text: 'Impact: x\nAdvice:\n- <bullet 1>' } });
  assert.equal(await generateSimulationSummary(summaryInput), fallback);

  stubOpenAi({ json: { output_text: 'resp_abc123' } });
  assert.equal(await generateSimulationSummary(summaryInput), fallback);
});

// --- deterministic fallbacks ----------------------------------------------

function auditContext(overrides: Partial<AuditInsightsContext> = {}): AuditInsightsContext {
  return {
    windowDays: 14,
    trend: [],
    totalEvents: 20,
    totalFailures: 0,
    peakDay: null,
    latestDay: { date: '2026-01-14', count: 2 },
    latestVsBaseline: { latestCount: 2, priorAverage: 1.5 },
    topActions: [{ action: 'LOGIN_SUCCESS', count: 12 }],
    topActors: [{ actor: 'ada@example.com', count: 9 }],
    recentFailures: [],
    ...overrides,
  };
}

test('buildDeterministicAuditInsights: quiet window reports no anomaly', () => {
  const text = buildDeterministicAuditInsights(auditContext());

  assert.match(text, /^Summary: The dashboard recorded 20 audit event\(s\) in the last 14 days\./);
  assert.match(text, /No failures were recorded/);
  assert.match(text, /- No clear anomaly beyond normal variation\./);
  assert.equal(isUsableAuditInsightsAnswer(text), true);
});

test('buildDeterministicAuditInsights: reports failures and a spike', () => {
  const text = buildDeterministicAuditInsights(
    auditContext({ totalFailures: 3, latestVsBaseline: { latestCount: 10, priorAverage: 2 } })
  );

  assert.match(text, /3 failure event\(s\) occurred/);
  assert.match(text, /spiked to 10 events versus a prior average of 2\.0/);
  assert.ok(!text.includes('No clear anomaly'));
});

test('buildDeterministicAuditInsights: a small spike (under 4 events) is not an anomaly', () => {
  const text = buildDeterministicAuditInsights(
    auditContext({ latestVsBaseline: { latestCount: 3, priorAverage: 0.5 } })
  );

  assert.match(text, /No clear anomaly/);
});

test('isUsable*Answer: rejects empty answers, missing Summary and echoed templates', () => {
  for (const check of [isUsableAuditInsightsAnswer, isUsableRoleRecommendationAnswer]) {
    assert.equal(check(''), false);
    assert.equal(check('Just some text'), false);
    assert.equal(check('Summary: <one short paragraph>'), false);
    assert.equal(check('Summary: ok\n- <bullet 1>'), false);
    assert.equal(check('Summary: All good.'), true);
  }
});

test('buildDeterministicRoleRecommendations: flags empty roles, overlap and broad roles', () => {
  const text = buildDeterministicRoleRecommendations({
    windowDays: 14,
    roles: [
      { id: '1', name: 'ADMIN', description: null, permissions: ['a', 'b'] },
      { id: '2', name: 'EDITOR', description: null, permissions: ['a'] },
      { id: '3', name: 'EMPTY', description: null, permissions: [] },
    ],
    overlapPairs: [{ roleA: 'ADMIN', roleB: 'EDITOR', sharedPermissions: ['a'], overlapCount: 1 }],
    rolesWithNoPermissions: ['EMPTY'],
    broadestRoles: [{ role: 'ADMIN', permissionCount: 2 }],
    auditSignals: [],
    roleAuditVisible: false,
  });

  assert.match(text, /3 role\(s\) and 2 distinct permission key\(s\)/);
  assert.match(text, /Review EMPTY/);
  assert.match(text, /Compare ADMIN and EDITOR/);
  assert.match(text, /- ADMIN currently has the broadest access footprint/);
  assert.equal(isUsableRoleRecommendationAnswer(text), true);
});

test('buildDeterministicRoleRecommendations: without audit access it says so', () => {
  const text = buildDeterministicRoleRecommendations({
    windowDays: 14,
    roles: [],
    overlapPairs: [],
    rolesWithNoPermissions: [],
    broadestRoles: [],
    auditSignals: [{ action: 'ROLE_UPDATED', count: 3 }],
    roleAuditVisible: false,
  });

  assert.match(text, /Audit-backed role evidence is limited/);
  assert.ok(!text.includes('ROLE_UPDATED'));
  assert.match(text, /No major role design risk is obvious/);
});

// --- generateAdminAssistantReply ------------------------------------------

const assistantContext = {
  prompt: 'Any risks or anomalies?',
  user: { id: 'u1', email: 'ada@example.com', name: 'Ada', permissions: ['audit.read'] },
  summary: {
    kpis: { usersTotal: null, rolesTotal: null, projectsTotal: null, auditTotalWindow: 12 },
    auditTrend: [
      { date: '2026-01-12', count: 1 },
      { date: '2026-01-13', count: 1 },
      { date: '2026-01-14', count: 9 },
    ],
    recentAudit: [],
  },
};

test('generateAdminAssistantReply: 503 when AI is not configured', async () => {
  await assert.rejects(
    generateAdminAssistantReply(assistantContext),
    (err: any) => err.status === 503 && err.code === 'AI_NOT_CONFIGURED'
  );
});

test('generateAdminAssistantReply: 502 when the provider is unreachable or errors', async () => {
  stubOpenAi(new Error('ECONNRESET'));
  await assert.rejects(
    generateAdminAssistantReply(assistantContext),
    (err: any) => err.status === 502 && err.code === 'AI_UPSTREAM_ERROR'
  );

  stubOpenAi({ ok: false, text: 'rate limited' });
  await assert.rejects(
    generateAdminAssistantReply(assistantContext),
    (err: any) => err.status === 502 && err.code === 'AI_UPSTREAM_ERROR'
  );
});

test('generateAdminAssistantReply: returns a usable AI answer as-is', async () => {
  stubOpenAi({ json: { output_text: 'Audit activity looks normal.' } });

  assert.equal(await generateAdminAssistantReply(assistantContext), 'Audit activity looks normal.');
});

test('generateAdminAssistantReply: falls back to a deterministic reply for template output', async () => {
  stubOpenAi({ json: { output_text: '- <bullet 1>' } });

  const answer = await generateAdminAssistantReply(assistantContext);

  assert.match(answer, /Observations:/);
  assert.match(answer, /spiked on 2026-01-14 to 9 events/);
});
