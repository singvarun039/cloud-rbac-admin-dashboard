import type { AuditLogRow } from '../../api/auditLogs';

// Formats the actor of an audit log row: "email (name)", email, raw user id, or "-".
export function actorLabel(row: AuditLogRow): string {
  if (row.actor?.email) {
    return row.actor.name ? `${row.actor.email} (${row.actor.name})` : row.actor.email;
  }
  return row.actorUserId || '-';
}
