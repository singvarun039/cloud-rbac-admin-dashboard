// Resolves the connection string for the real-database test suite.
//
// Order:
//   1. TEST_DATABASE_URL, when set (CI sets it).
//   2. Otherwise it is built from the repo-root .env used by Docker Compose:
//      postgresql://$POSTGRES_USER:$POSTGRES_PASSWORD@localhost:$DB_PORT/${POSTGRES_DB}_test
//
// SAFETY: every test file truncates all tables, so the database name must end
// in "_test". Anything else is refused before a connection is made.
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

function fromComposeEnv(): string | null {
  const envPath = path.resolve(__dirname, '../../../.env');
  if (!fs.existsSync(envPath)) return null;
  const vars = dotenv.parse(fs.readFileSync(envPath));
  const user = vars.POSTGRES_USER || 'postgres';
  const password = vars.POSTGRES_PASSWORD || 'postgres';
  const port = vars.DB_PORT || '5432';
  const db = `${vars.POSTGRES_DB || 'crbad'}_test`;
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@localhost:${port}/${db}?schema=public`;
}

export function resolveTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL || fromComposeEnv();
  if (!url) {
    throw new Error(
      'No test database configured. Set TEST_DATABASE_URL, or create the repo-root .env ' +
        '(see .env.example) and start Postgres with `docker compose up -d db`.'
    );
  }

  let dbName: string;
  try {
    dbName = new URL(url).pathname.replace(/^\//, '');
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid URL.');
  }
  if (!dbName.endsWith('_test')) {
    // Never print the URL: it contains the password.
    throw new Error(
      `Refusing to run: the test database name "${dbName}" must end in "_test". ` +
        'The real-database suite deletes every row in every table.'
    );
  }
  return url;
}
