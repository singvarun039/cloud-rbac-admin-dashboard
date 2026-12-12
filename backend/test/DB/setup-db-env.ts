// Preloaded by `npm run test:db` before any test file imports application code.
// Points the app at the *_test database (see testDbUrl.ts for the safety check).
import { resolveTestDatabaseUrl } from './testDbUrl';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = resolveTestDatabaseUrl();
process.env.LOG_LEVEL ??= 'silent';

// Each file logs in many times from the same IP; keep the auth limiters out of the way.
process.env.AUTH_LOGIN_RATE_LIMIT_MAX = '10000';
process.env.AUTH_REFRESH_RATE_LIMIT_MAX = '10000';

// AI features must never call a real provider from this suite.
process.env.OPENAI_API_KEY = '';
