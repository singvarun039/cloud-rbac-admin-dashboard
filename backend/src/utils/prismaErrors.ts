import { Prisma } from '@prisma/client';

// Returns what a unique-constraint violation (P2002) names as its cause: the
// column names and/or the constraint (index) name. Empty for any other error.
//
// Where Prisma puts this depends on the engine: the classic engine sets
// `meta.target` (field names, or the index name), while driver adapters such as
// @prisma/adapter-pg (used in src/db/prisma.ts) leave `target` unset and report
// `meta.driverAdapterError.cause.constraint` as `{ fields }` or `{ index }`.
export function uniqueViolationTargets(err: unknown): string[] {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return [];

  const meta = (err.meta ?? {}) as Record<string, any>;
  const out: string[] = [];

  const target = meta.target;
  if (Array.isArray(target)) out.push(...target.map(String));
  else if (typeof target === 'string') out.push(target);

  const constraint = meta.driverAdapterError?.cause?.constraint;
  if (Array.isArray(constraint?.fields)) out.push(...constraint.fields.map(String));
  if (typeof constraint?.index === 'string') out.push(constraint.index);

  return out;
}

// True when `err` is a P2002 caused by `field` or by one of `indexNames`.
export function isUniqueViolationOn(err: unknown, field: string, indexNames: string[] = []) {
  const targets = uniqueViolationTargets(err);
  return targets.includes(field) || indexNames.some((name) => targets.includes(name));
}
