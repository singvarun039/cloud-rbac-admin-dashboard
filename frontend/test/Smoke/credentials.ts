import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL ?? 'rbac_admin@rbac.local';
export const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD ?? 'rbac@1234';
export const VIEWER_EMAIL = process.env.SMOKE_VIEWER_EMAIL ?? 'rbac_viewer@rbac.local';
export const VIEWER_PASSWORD = process.env.SMOKE_VIEWER_PASSWORD ?? 'rbac@1234';
export const EDITOR_EMAIL = process.env.SMOKE_EDITOR_EMAIL ?? 'rbac_editor@rbac.local';
export const EDITOR_PASSWORD = process.env.SMOKE_EDITOR_PASSWORD ?? 'rbac@1234';

// Admin session written by global setup and reused by the admin tests, so a run
// spends one admin sign-in on them instead of one per test.
export const ADMIN_STORAGE_STATE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../playwright/.auth/smoke-admin.json'
);
