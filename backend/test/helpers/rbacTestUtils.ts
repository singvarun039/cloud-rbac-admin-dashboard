// Shared helpers for HTTP-level RBAC tests (Supertest + node:test).
//
// Nothing here touches a real database: every Prisma call a test reaches is
// replaced with a stub, and stubs are restored after each test.
import { prisma } from '../../src/db/prisma';
import { signAccessToken } from '../../src/utils/jwt';

type Restore = () => void;
const restores: Restore[] = [];

// Replaces `obj[key]` for the current test, e.g. a service module's export:
//   stubExport(auditInsights, 'generateAuditInsights', async () => ({ ... }))
// Works because the CommonJS output calls exports through the module object.
export function stubExport(obj: any, key: string, impl: unknown) {
  const original = obj[key];
  obj[key] = impl;
  restores.push(() => {
    obj[key] = original;
  });
}

// Replaces `prisma.<target>.<method>` (or `prisma.<method>` when target is null)
// for the current test. Call restorePrismaStubs() in afterEach.
export function stubPrisma(target: string | null, method: string, impl: (...args: any[]) => unknown) {
  const owner: any = target ? (prisma as any)[target] : prisma;
  const original = owner[method];
  owner[method] = impl;
  restores.push(() => {
    owner[method] = original;
  });
}

export function restorePrismaStubs() {
  while (restores.length) restores.pop()!();
}

// Makes `prisma.$transaction([...])` resolve the array of stubbed queries.
export function stubTransaction() {
  stubPrisma(null, '$transaction', async (ops: unknown[]) => Promise.all(ops));
}

// Signs a real access token and stubs the user lookup done by `authenticate`
// so the request is authenticated with exactly `permissions`.
// Each call gets a fresh user id unless one is given, so per-user rate limiters
// (e.g. the AI limiter) never carry over between tests.
let userSeq = 0;
export function authAs(permissions: string[], opts: { userId?: string; isActive?: boolean } = {}) {
  const userId = opts.userId ?? `user-test-${++userSeq}`;
  stubPrisma('user', 'findFirst', async () => ({
    id: userId,
    email: 'tester@example.com',
    firstName: 'Test',
    lastName: 'User',
    isActive: opts.isActive ?? true,
    roles: [
      {
        createdAt: new Date(),
        role: {
          id: 'role-test',
          name: 'TEST_ROLE',
          permissions: permissions.map((key, i) => ({
            createdAt: new Date(),
            permission: { id: `perm-${i}`, key },
          })),
        },
      },
    ],
  }));
  return `Bearer ${signAccessToken(userId)}`;
}
