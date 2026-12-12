// env.ts validates configuration on import and calls process.exit(1) on
// failure, so each case runs in a child process. Every relevant variable is
// set explicitly (dotenv never overrides a variable that is already set, even
// to ''), so a local .env cannot change the outcome.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const backendRoot = path.resolve(__dirname, '../..');

function loadEnvWith(vars: Record<string, string>) {
  return spawnSync(
    process.execPath,
    ['-r', 'ts-node/register', '-e', "require('./src/config/env')"],
    {
      cwd: backendRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        TS_NODE_TRANSPILE_ONLY: 'true',
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        JWT_ACCESS_SECRET: '',
        JWT_REFRESH_SECRET: '',
        REFRESH_TOKEN_HASH_SECRET: '',
        FRONTEND_ORIGIN: '',
        ...vars,
      },
    }
  );
}

const strongSecrets = {
  JWT_ACCESS_SECRET: 'a-strong-access-secret-value-123',
  JWT_REFRESH_SECRET: 'a-strong-refresh-secret-value-456',
  REFRESH_TOKEN_HASH_SECRET: 'a-strong-hash-secret-value-789',
  FRONTEND_ORIGIN: 'https://admin.example.com',
};

test('env: development starts without JWT secrets', () => {
  const run = loadEnvWith({ NODE_ENV: 'development' });

  assert.equal(run.status, 0, run.stderr);
});

test('env: a missing DATABASE_URL always fails startup', () => {
  const run = loadEnvWith({ NODE_ENV: 'development', DATABASE_URL: '' });

  assert.equal(run.status, 1);
  assert.match(run.stderr, /DATABASE_URL is not set/);
});

test('env: production rejects placeholder secrets and a missing FRONTEND_ORIGIN', () => {
  const run = loadEnvWith({
    NODE_ENV: 'production',
    JWT_ACCESS_SECRET: 'change-me-access',
    JWT_REFRESH_SECRET: 'change-me-refresh',
  });

  assert.equal(run.status, 1);
  for (const key of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'REFRESH_TOKEN_HASH_SECRET', 'FRONTEND_ORIGIN']) {
    assert.match(run.stderr, new RegExp(key));
  }
});

test('env: production failure output never contains secret values', () => {
  const run = loadEnvWith({
    NODE_ENV: 'production',
    ...strongSecrets,
    FRONTEND_ORIGIN: '',
  });

  assert.equal(run.status, 1);
  for (const value of Object.values(strongSecrets).slice(0, 3)) {
    assert.ok(!run.stderr.includes(value));
  }
});

test('env: production starts with strong secrets and FRONTEND_ORIGIN', () => {
  const run = loadEnvWith({ NODE_ENV: 'production', ...strongSecrets });

  assert.equal(run.status, 0, run.stderr);
});
