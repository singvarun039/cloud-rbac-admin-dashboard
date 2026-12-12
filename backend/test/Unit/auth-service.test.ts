// Unit tests for AuthService (login / refresh / logout). The Supertest auth
// tests replace AuthService entirely, so this is where its own logic is tested.
// Prisma is stubbed; JWT signing, password hashing and token hashing are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthService } from '../../src/modules/auth/auth.service';
import { hashPassword } from '../../src/utils/password';
import { signRefreshToken, verifyAccessToken, verifyRefreshToken } from '../../src/utils/jwt';
import { hashRefreshToken } from '../../src/utils/refreshToken';
import { restorePrismaStubs, stubPrisma } from '../helpers/rbacTestUtils';

let passwordHash: string;

test.before(async () => {
  passwordHash = await hashPassword('correct-horse');
});

test.afterEach(() => {
  restorePrismaStubs();
});

function forbid(target: string | null, method: string) {
  stubPrisma(target, method, async () => {
    throw new Error(`prisma.${target ?? '(client)'}.${method} must not run`);
  });
}

function dbUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
    isActive: true,
    passwordHash,
    ...overrides,
  };
}

// --- login ----------------------------------------------------------------

test('AuthService.login: unknown email returns null and creates no session', async () => {
  stubPrisma('user', 'findUnique', async () => null);
  forbid('session', 'create');

  assert.equal(await AuthService.login({ email: 'nobody@example.com', password: 'x' }), null);
});

test('AuthService.login: inactive user returns null even with the right password', async () => {
  stubPrisma('user', 'findUnique', async () => dbUser({ isActive: false }));
  forbid('session', 'create');

  assert.equal(await AuthService.login({ email: 'ada@example.com', password: 'correct-horse' }), null);
});

test('AuthService.login: wrong password returns null', async () => {
  stubPrisma('user', 'findUnique', async () => dbUser());
  forbid('session', 'create');

  assert.equal(await AuthService.login({ email: 'ada@example.com', password: 'wrong' }), null);
});

test('AuthService.login: normalizes the email before the lookup', async () => {
  let where: any;
  stubPrisma('user', 'findUnique', async (args: any) => {
    where = args.where;
    return null;
  });

  await AuthService.login({ email: '  Ada@Example.COM ', password: 'x' });

  assert.deepEqual(where, { email: 'ada@example.com' });
});

test('AuthService.login: success returns a token pair and stores only the token hash', async () => {
  let sessionData: any;
  stubPrisma('user', 'findUnique', async () => dbUser());
  stubPrisma('session', 'create', async (args: any) => {
    sessionData = args.data;
    return { id: 'session-1' };
  });

  const result = await AuthService.login(
    { email: 'ada@example.com', password: 'correct-horse' },
    { userAgent: 'test-agent', ipAddress: '10.0.0.1' }
  );

  assert.ok(result);
  assert.deepEqual(result.user, { id: 'user-1', email: 'ada@example.com', name: 'Ada Lovelace' });
  assert.equal(verifyAccessToken(result.accessToken).sub, 'user-1');
  assert.equal(verifyRefreshToken(result.refreshToken).sub, 'user-1');

  // SECURITY: the stored session holds the HMAC of the token, never the token.
  assert.equal(sessionData.refreshTokenHash, hashRefreshToken(result.refreshToken));
  assert.ok(!JSON.stringify(sessionData).includes(result.refreshToken));
  assert.equal(sessionData.userId, 'user-1');
  assert.equal(sessionData.userAgent, 'test-agent');
  assert.equal(sessionData.ipAddress, '10.0.0.1');
  assert.ok(sessionData.expiresAt instanceof Date && sessionData.expiresAt > new Date());
});

// --- refresh --------------------------------------------------------------

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'session-1',
    userId: 'user-1',
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    user: { isActive: true },
    ...overrides,
  };
}

// A fake transaction client recording what the rotation does.
function stubRotation(opts: { revokedCount?: number } = {}) {
  const calls: { revoke?: any; create?: any; link?: any } = {};
  const tx = {
    session: {
      updateMany: async (args: any) => {
        calls.revoke = args;
        return { count: opts.revokedCount ?? 1 };
      },
      create: async (args: any) => {
        calls.create = args;
        return { id: 'session-2' };
      },
      update: async (args: any) => {
        calls.link = args;
        return {};
      },
    },
  };
  stubPrisma(null, '$transaction', async (fn: (t: typeof tx) => unknown) => fn(tx));
  return calls;
}

// refresh() swallows errors from its transaction (returns null), so a throwing
// stub would hide a missing check. Record the call instead and assert on it.
function trackRotation() {
  const state = { called: false };
  stubPrisma(null, '$transaction', async () => {
    state.called = true;
    return { accessToken: 'rotated', refreshToken: 'rotated' };
  });
  return state;
}

test('AuthService.refresh: a malformed token returns null without touching the DB', async () => {
  forbid('session', 'findUnique');

  assert.equal(await AuthService.refresh('not-a-jwt'), null);
});

test('AuthService.refresh: an access token is not accepted as a refresh token', async () => {
  forbid('session', 'findUnique');
  const { signAccessToken } = await import('../../src/utils/jwt');

  assert.equal(await AuthService.refresh(signAccessToken('user-1')), null);
});

test('AuthService.refresh: a token with no matching session returns null', async () => {
  const { token } = signRefreshToken('user-1');
  stubPrisma('session', 'findUnique', async () => null);
  const rotation = trackRotation();

  assert.equal(await AuthService.refresh(token), null);
  assert.equal(rotation.called, false);
});

test('AuthService.refresh: looks the session up by token hash, not by token', async () => {
  const { token } = signRefreshToken('user-1');
  let where: any;
  stubPrisma('session', 'findUnique', async (args: any) => {
    where = args.where;
    return null;
  });

  await AuthService.refresh(token);

  assert.deepEqual(where, { refreshTokenHash: hashRefreshToken(token) });
});

test('AuthService.refresh: a revoked session returns null', async () => {
  const { token } = signRefreshToken('user-1');
  stubPrisma('session', 'findUnique', async () => sessionRow({ revokedAt: new Date() }));
  const rotation = trackRotation();

  assert.equal(await AuthService.refresh(token), null);
  assert.equal(rotation.called, false);
});

test('AuthService.refresh: an expired session returns null', async () => {
  const { token } = signRefreshToken('user-1');
  stubPrisma('session', 'findUnique', async () => sessionRow({ expiresAt: new Date(Date.now() - 1) }));
  const rotation = trackRotation();

  assert.equal(await AuthService.refresh(token), null);
  assert.equal(rotation.called, false);
});

test('AuthService.refresh: a deactivated user cannot refresh', async () => {
  const { token } = signRefreshToken('user-1');
  stubPrisma('session', 'findUnique', async () => sessionRow({ user: { isActive: false } }));
  const rotation = trackRotation();

  assert.equal(await AuthService.refresh(token), null);
  assert.equal(rotation.called, false);
});

test('AuthService.refresh: a session belonging to another user returns null', async () => {
  const { token } = signRefreshToken('user-1');
  stubPrisma('session', 'findUnique', async () => sessionRow({ userId: 'user-2' }));
  const rotation = trackRotation();

  assert.equal(await AuthService.refresh(token), null);
  assert.equal(rotation.called, false);
});

test('AuthService.refresh: rotates the session and returns a new token pair', async () => {
  const { token } = signRefreshToken('user-1');
  stubPrisma('session', 'findUnique', async () => sessionRow());
  const calls = stubRotation();

  const result = await AuthService.refresh(token, { userAgent: 'ua', ipAddress: '10.0.0.2' });

  assert.ok(result);
  assert.notEqual(result.refreshToken, token);
  assert.equal(verifyAccessToken(result.accessToken).sub, 'user-1');
  assert.equal(verifyRefreshToken(result.refreshToken).sub, 'user-1');
  // Old session is revoked only if still unrevoked (single-use guard).
  assert.deepEqual(calls.revoke.where, { id: 'session-1', revokedAt: null });
  // New session stores the hash of the new token.
  assert.equal(calls.create.data.refreshTokenHash, hashRefreshToken(result.refreshToken));
  assert.equal(calls.create.data.userId, 'user-1');
  assert.equal(calls.create.data.userAgent, 'ua');
  // Old session points at its replacement for traceability.
  assert.deepEqual(calls.link, {
    where: { id: 'session-1' },
    data: { replacedBySessionId: 'session-2' },
  });
});

test('AuthService.refresh: losing the single-use race (token reused) returns null', async () => {
  const { token } = signRefreshToken('user-1');
  stubPrisma('session', 'findUnique', async () => sessionRow());
  const calls = stubRotation({ revokedCount: 0 });

  assert.equal(await AuthService.refresh(token), null);
  assert.equal(calls.create, undefined);
});

// --- logout ---------------------------------------------------------------

test('AuthService.logout: revokes the open session matching the token hash', async () => {
  const { token } = signRefreshToken('user-1');
  let args: any;
  stubPrisma('session', 'updateMany', async (a: any) => {
    args = a;
    return { count: 1 };
  });

  assert.deepEqual(await AuthService.logout(token), { success: true });
  assert.deepEqual(args.where, { refreshTokenHash: hashRefreshToken(token), revokedAt: null });
  assert.ok(args.data.revokedAt instanceof Date);
});

test('AuthService.logout: succeeds for unknown or non-JWT tokens (no existence leak)', async () => {
  stubPrisma('session', 'updateMany', async () => ({ count: 0 }));

  assert.deepEqual(await AuthService.logout('garbage-token'), { success: true });
});
