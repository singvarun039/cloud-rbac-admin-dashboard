import type { Request, Response } from 'express';
import { prisma } from '../../db/prisma';
import { AppError } from '../../errors/AppError';
import { ok } from '../../utils/apiResponse';
import { writeAuditLog } from '../../services/auditLog.service';
import { assertNotLastActiveAdmin, assertNotSelf, revokeUserSessions } from './users.helpers';

export async function permanentDeleteUser(req: Request, res: Response) {
  const userId = (req.params as any).id as string;

  assertNotSelf(req.user?.id, userId, 'delete');

  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      isActive: true,
      roles: { select: { role: { select: { name: true } } } },
    },
  });

  if (!target) throw AppError.notFound('User not found');

  await assertNotLastActiveAdmin(target, 'delete');

  await prisma.user.delete({ where: { id: userId } });

  await writeAuditLog({
    req,
    action: 'USER_DELETED',
    entityType: 'USER',
    entityId: userId,
    actorUserId: req.user?.id ?? null,
    meta: {
      email: target.email,
      name: [target.firstName, target.lastName].filter(Boolean).join(' ') || null,
      status: target.isActive ? 'ACTIVE' : 'INACTIVE',
    },
  });

  return ok(res, req, { success: true }, 200);
}

export async function deactivateUser(req: Request, res: Response) {
  const userId = (req.params as any).id as string;

  // Deactivating yourself would immediately lock you out.
  assertNotSelf(req.user?.id, userId, 'deactivate');

  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
      roles: { select: { role: { select: { name: true } } } },
    },
  });

  if (!existing) throw AppError.notFound('User not found');
  if (!existing.isActive) return ok(res, req, { success: true }, 200);

  await assertNotLastActiveAdmin(existing, 'deactivate');

  // Deactivate and revoke every open session in one transaction, so the user's
  // refresh tokens stop working immediately and stay dead if reactivated.
  const [disabled] = await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { isActive: false },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    revokeUserSessions(userId),
  ]);

  await writeAuditLog({
    req,
    action: 'USER_DEACTIVATED',
    entityType: 'USER',
    entityId: disabled.id,
    actorUserId: req.user?.id ?? null,
    meta: {
      email: disabled.email,
      name: [disabled.firstName, disabled.lastName].filter(Boolean).join(' ') || null,
      status: disabled.isActive ? 'ACTIVE' : 'INACTIVE',
    },
  });

  return ok(res, req, { success: true }, 200);
}
