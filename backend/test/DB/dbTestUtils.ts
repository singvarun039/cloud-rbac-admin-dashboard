// Helpers for the real-database suite: nothing is stubbed. Each test file calls
// resetDb() + seedBase() in beforeEach, so tests start from the same known rows.
import request from 'supertest';
import type { Express } from 'express';
import { prisma } from '../../src/db/prisma';
import { hashPassword } from '../../src/utils/password';
import { createApp } from '../../src/app';

export { prisma };

export const PASSWORD = 'Passw0rd!123';

export const ALL_PERMISSION_KEYS = [
  'users.read',
  'users.write',
  'users.edit',
  'roles.read',
  'roles.write',
  'roles.edit',
  'permissions.read',
  'projects.read',
  'projects.write',
  'projects.edit',
  'audit.read',
] as const;

const ROLE_PERMISSIONS: Record<string, readonly string[]> = {
  ADMIN: ALL_PERMISSION_KEYS,
  EDITOR: [
    'users.read',
    'users.edit',
    'projects.read',
    'projects.edit',
    'audit.read',
    'roles.read',
    'permissions.read',
  ],
  VIEWER: ['users.read', 'projects.read', 'audit.read', 'roles.read', 'permissions.read'],
};

export type Seed = {
  roles: Record<'ADMIN' | 'EDITOR' | 'VIEWER', string>;
  users: Record<'admin' | 'editor' | 'viewer', { id: string; email: string }>;
};

let app: Express | null = null;
export function getApp(): Express {
  app ??= createApp();
  return app;
}

// Deletes every row. Guarded twice: setup-db-env refuses non-*_test databases,
// and this checks the live connection before truncating.
export async function resetDb() {
  const [{ db }] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
    'SELECT current_database() AS db'
  );
  if (!db.endsWith('_test')) throw new Error(`Refusing to truncate database "${db}"`);
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "AuditLog", "Session", "UserRole", "RolePermission", "Project", "User", "Role", "Permission" CASCADE'
  );
}

let passwordHash: string | null = null;

// Same shape as prisma/seed.ts: permissions, ADMIN/EDITOR/VIEWER, one user each.
export async function seedBase(): Promise<Seed> {
  passwordHash ??= await hashPassword(PASSWORD);

  await prisma.permission.createMany({
    data: ALL_PERMISSION_KEYS.map((key) => ({ key, description: key })),
  });
  const permissions = await prisma.permission.findMany({ select: { id: true, key: true } });
  const permId = new Map(permissions.map((p) => [p.key, p.id]));

  const roles = {} as Seed['roles'];
  for (const [name, keys] of Object.entries(ROLE_PERMISSIONS)) {
    const role = await prisma.role.create({ data: { name, description: `${name} role` } });
    await prisma.rolePermission.createMany({
      data: keys.map((k) => ({ roleId: role.id, permissionId: permId.get(k)! })),
    });
    roles[name as keyof Seed['roles']] = role.id;
  }

  const users = {} as Seed['users'];
  for (const [key, roleName] of [
    ['admin', 'ADMIN'],
    ['editor', 'EDITOR'],
    ['viewer', 'VIEWER'],
  ] as const) {
    const email = `${key}@rbac.test`;
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        firstName: key[0].toUpperCase() + key.slice(1),
        lastName: 'Tester',
      },
    });
    await prisma.userRole.create({ data: { userId: user.id, roleId: roles[roleName] } });
    users[key] = { id: user.id, email };
  }

  return { roles, users };
}

export async function createUserWithRole(email: string, roleId: string, isActive = true) {
  passwordHash ??= await hashPassword(PASSWORD);
  const user = await prisma.user.create({ data: { email, passwordHash, isActive } });
  await prisma.userRole.create({ data: { userId: user.id, roleId } });
  return user;
}

// Logs in through the real endpoint and returns the token pair.
export async function login(email: string, password = PASSWORD) {
  const res = await request(getApp()).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) {
    throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.data as { accessToken: string; refreshToken: string; user: { id: string } };
}

export async function bearer(email: string) {
  const { accessToken } = await login(email);
  return `Bearer ${accessToken}`;
}

export async function auditActions() {
  const rows = await prisma.auditLog.findMany({
    orderBy: { createdAt: 'asc' },
    select: { action: true },
  });
  return rows.map((r) => r.action);
}
