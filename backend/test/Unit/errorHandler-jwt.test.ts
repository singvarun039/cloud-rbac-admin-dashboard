// Unit tests for the central error handler (every error class it maps) and the
// JWT verification edge cases. No HTTP server and no database.
import '../../src/types/register';
import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { errorHandler } from '../../src/middlewares/errorHandler';
import { AppError } from '../../src/errors/AppError';
import { env } from '../../src/config/env';
import { verifyAccessToken, verifyRefreshToken } from '../../src/utils/jwt';

function fakeRes(headersSent = false) {
  return {
    headersSent,
    statusCode: 0,
    body: undefined as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
}

const req = { requestId: 'req-1', get: () => undefined } as any;

function handle(err: unknown) {
  const res = fakeRes();
  errorHandler(err, req, res as any, () => {});
  return res;
}

function known(code: string, meta: Record<string, unknown> = {}) {
  return new Prisma.PrismaClientKnownRequestError('boom', { code, clientVersion: 'test', meta });
}

// --- errorHandler -----------------------------------------------------------

test('errorHandler: body-parser errors become 400 / 413 without parser details', () => {
  const parse = handle({
    type: 'entity.parse.failed',
    status: 400,
    expose: true,
    message: 'Unexpected token',
  });
  assert.equal(parse.statusCode, 400);
  assert.deepEqual(parse.body.error, { code: 'BAD_REQUEST', message: 'Malformed JSON body' });

  const large = handle({ type: 'entity.too.large', status: 413, expose: true });
  assert.equal(large.statusCode, 413);
  assert.equal(large.body.error.code, 'PAYLOAD_TOO_LARGE');

  const charset = handle({ type: 'charset.unsupported', status: 415, expose: true, message: 'x' });
  assert.equal(charset.statusCode, 415);
  assert.deepEqual(charset.body.error, { code: 'BAD_REQUEST', message: 'Bad request' });
});

test('errorHandler: Prisma initialization errors and P2021 report DB_NOT_READY', () => {
  const init = handle(new Prisma.PrismaClientInitializationError("Can't reach database", 'test'));
  assert.equal(init.statusCode, 500);
  assert.equal(init.body.error.code, 'DB_NOT_READY');
  assert.ok(!JSON.stringify(init.body).includes("Can't reach"));

  const missingTable = handle(known('P2021'));
  assert.equal(missingTable.statusCode, 500);
  assert.equal(missingTable.body.error.code, 'DB_NOT_READY');
});

test('errorHandler: Prisma validation errors become a generic 400', () => {
  const res = handle(
    new Prisma.PrismaClientValidationError('Unknown arg `foo`', { clientVersion: 'test' })
  );
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body.error, { code: 'BAD_REQUEST', message: 'Bad request' });
});

test('errorHandler: a thrown ZodError becomes VALIDATION_ERROR with field details', () => {
  const parsed = z.object({ email: z.string().email() }).safeParse({ email: 'nope' });
  assert.equal(parsed.success, false);

  const res = handle(parsed.error);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  assert.equal(res.body.error.details.issues[0].path, 'email');
  assert.ok(res.body.error.details.fieldErrors.email);
});

test('errorHandler: AppErrors keep their status, code, message and details', () => {
  const res = handle(AppError.conflict('Taken', { field: 'name' }));
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, {
    ok: false,
    error: { code: 'CONFLICT', message: 'Taken', details: { field: 'name' } },
    requestId: 'req-1',
  });

  const server = handle(new AppError(502, 'AI_UPSTREAM_ERROR', 'Upstream failed'));
  assert.equal(server.statusCode, 502);
  assert.equal(server.body.error.code, 'AI_UPSTREAM_ERROR');
});

test('errorHandler: Prisma P2002 / P2025 / P2003 map to 409 / 404 / 409', () => {
  const unique = handle(known('P2002', { target: ['email'] }));
  assert.equal(unique.statusCode, 409);
  assert.deepEqual(unique.body.error.details, { target: ['email'] });

  const missing = handle(known('P2025'));
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.body.error.code, 'NOT_FOUND');

  const fk = handle(known('P2003', { field_name: 'Project_ownerId_fkey (index)' }));
  assert.equal(fk.statusCode, 409);
  assert.deepEqual(fk.body.error.details, { fieldName: 'Project_ownerId_fkey (index)' });
});

test('errorHandler: other Prisma codes and unknown errors are 500s that leak nothing', () => {
  const other = handle(known('P1001'));
  assert.equal(other.statusCode, 500);
  assert.deepEqual(other.body.error, { code: 'INTERNAL', message: 'Internal server error' });

  const crash = handle(new TypeError('secret stack detail'));
  assert.equal(crash.statusCode, 500);
  assert.equal(crash.body.error.code, 'INTERNAL');
  assert.ok(!JSON.stringify(crash.body).includes('secret stack detail'));
});

test('errorHandler: does nothing once headers were already sent', () => {
  const res = fakeRes(true);
  errorHandler(new Error('late'), req, res as any, () => {});
  assert.equal(res.statusCode, 0);
  assert.equal(res.body, undefined);
});

// --- jwt verification -------------------------------------------------------

test('verifyAccessToken: rejects a token without a string subject or with another secret', () => {
  const noSub = jwt.sign({ foo: 'bar' }, env.JWT_ACCESS_SECRET);
  assert.throws(() => verifyAccessToken(noSub), /Invalid token payload/);

  const numericSub = jwt.sign({ sub: 42 } as any, env.JWT_ACCESS_SECRET);
  assert.throws(() => verifyAccessToken(numericSub));

  const otherSecret = jwt.sign({ sub: 'user-1' }, 'some-other-secret');
  assert.throws(() => verifyAccessToken(otherSecret), /invalid signature/);

  const expired = jwt.sign({ sub: 'user-1' }, env.JWT_ACCESS_SECRET, { expiresIn: -10 });
  assert.throws(() => verifyAccessToken(expired), /jwt expired/);
});

test('verifyRefreshToken: requires sub, jti and typ "refresh"', () => {
  const secret = env.JWT_REFRESH_SECRET;
  assert.throws(
    () => verifyRefreshToken(jwt.sign({ jti: 'j', typ: 'refresh' }, secret)),
    /Invalid token payload/
  );
  assert.throws(
    () => verifyRefreshToken(jwt.sign({ sub: 'user-1', typ: 'refresh' }, secret)),
    /Invalid token payload/
  );
  assert.throws(
    () => verifyRefreshToken(jwt.sign({ sub: 'user-1', jti: 'j', typ: 'access' }, secret)),
    /Invalid token type/
  );
  assert.deepEqual(
    verifyRefreshToken(jwt.sign({ sub: 'user-1', jti: 'j', typ: 'refresh' }, secret)),
    {
      sub: 'user-1',
      jti: 'j',
      typ: 'refresh',
    }
  );
});
