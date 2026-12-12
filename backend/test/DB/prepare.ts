// Run once before the real-database suite (`npm run test:db` does this):
// creates the *_test database if it is missing and applies every migration.
import { execSync } from 'node:child_process';
import { Client } from 'pg';
import { resolveTestDatabaseUrl } from './testDbUrl';

async function ensureDatabase(url: string) {
  const target = new URL(url);
  const dbName = target.pathname.replace(/^\//, '');

  const admin = new URL(url);
  admin.pathname = '/postgres';
  admin.search = '';

  const client = new Client({ connectionString: admin.toString() });
  try {
    await client.connect();
  } catch (err) {
    const code = (err as { code?: string }).code ?? 'unknown';
    throw new Error(
      `Cannot reach Postgres at ${target.hostname}:${target.port || 5432} (${code}). ` +
        'Start it with `docker compose up -d db` or set TEST_DATABASE_URL.'
    );
  }
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) {
      // Identifiers cannot be parameterised; the name was validated by resolveTestDatabaseUrl.
      await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
      console.log(`Created database ${dbName}`);
    }
  } finally {
    await client.end();
  }
}

async function main() {
  const url = resolveTestDatabaseUrl();
  await ensureDatabase(url);
  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url, PRISMA_DATABASE_URL: url },
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
