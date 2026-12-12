// Preloaded by `npm test` before any test file imports application code.
//
// src/config/env.ts validates the environment on import and exits when
// DATABASE_URL is missing. The test suite mocks every database call (pg.Pool
// connects lazily), so a placeholder URL is enough. Values already exported in
// the shell take precedence; .env is not consulted for these keys.
process.env.NODE_ENV ??= 'test';
process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test?schema=public';

// Keep request logs out of test output. Run `LOG_LEVEL=info npm test` to see them.
process.env.LOG_LEVEL ??= 'silent';
