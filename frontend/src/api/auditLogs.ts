import { api } from './client';
import { unwrapData } from '../types/api';

export type AuditActor = {
  id: string;
  email: string;
  name: string | null;
};

export type AuditLogRow = {
  id: string;
  createdAt: string;
  action: string;
  actorUserId: string | null;
  actor?: AuditActor;
  entityType: string;
  entityId: string | null;
  requestId: string | null;
  meta: unknown;
  ipAddress?: string | null;
  userAgent?: string | null;
};

export type AuditLogsResponse = {
  data: AuditLogRow[];
  meta: {
    page: number;
    limit: number;
    total: number;
    hasNext: boolean;
  };
};

export type GetAuditLogsParams = {
  page: number;
  limit: number;
  action?: string;
  actorUserId?: string;
  actorEmail?: string;
  dateFrom?: string;
  dateTo?: string;
  entityType?: string;
  entityId?: string;
  requestId?: string;
};

// Narrows unknown values into plain object records.
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

// Checks whether a value matches the backend's audit log list payload.
function isAuditLogsData(value: unknown): value is {
  items: AuditLogRow[];
  meta: { page: number; limit: number; total: number; hasNext: boolean };
} {
  if (!value || typeof value !== 'object') return false;
  return 'items' in value && 'meta' in value;
}

// Normalizes backend audit log list responses into the frontend shape.
function unwrapAuditLogsResponse(payload: unknown): AuditLogsResponse {
  const unwrapped = unwrapData<unknown>(payload) ?? payload;
  if (isAuditLogsData(unwrapped)) {
    return {
      data: unwrapped.items,
      meta: unwrapped.meta,
    };
  }

  const record = asRecord(unwrapped);
  if (record && Array.isArray(record.items) && record.meta) {
    return {
      data: record.items as AuditLogRow[],
      meta: record.meta as AuditLogsResponse['meta'],
    };
  }

  throw new Error('Unexpected audit logs response format');
}

export type AuditLogsSummary = {
  total: number;
  last24h: number;
  failures: number;
};

export type AuditLogsFilters = Omit<GetAuditLogsParams, 'page' | 'limit'>;

// Turns a YYYY-MM-DD picked in the browser into the UTC instant where that local
// day starts (or ends), so the filter covers the user's own calendar day rather
// than the UTC one. Other values pass through unchanged.
export function localDayBoundaryIso(value: string, edge: 'start' | 'end'): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const [, y, m, d] = match;
  const date =
    edge === 'start'
      ? new Date(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0)
      : new Date(Number(y), Number(m) - 1, Number(d), 23, 59, 59, 999);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

// Builds the query string shared by the list and summary endpoints.
function buildFilterQuery(params: AuditLogsFilters): Record<string, unknown> {
  const query: Record<string, unknown> = {};

  const trimmedAction = (params.action ?? '').trim();
  if (trimmedAction && trimmedAction !== 'ALL') query.action = trimmedAction;

  const actorUserId = (params.actorUserId ?? '').trim();
  if (actorUserId) query.actorUserId = actorUserId;

  const actorEmail = (params.actorEmail ?? '').trim();
  if (actorEmail) query.actorEmail = actorEmail;

  const entityType = (params.entityType ?? '').trim();
  if (entityType) query.entityType = entityType;

  const entityId = (params.entityId ?? '').trim();
  if (entityId) query.entityId = entityId;

  const requestId = (params.requestId ?? '').trim();
  if (requestId) query.requestId = requestId;

  const dateFrom = (params.dateFrom ?? '').trim();
  if (dateFrom) query.dateFrom = localDayBoundaryIso(dateFrom, 'start');

  const dateTo = (params.dateTo ?? '').trim();
  if (dateTo) query.dateTo = localDayBoundaryIso(dateTo, 'end');

  return query;
}

// Loads a paginated list of audit logs.
export async function getAuditLogs(
  params: GetAuditLogsParams,
  options?: { signal?: AbortSignal }
): Promise<AuditLogsResponse> {
  const query: Record<string, unknown> = {
    page: params.page,
    limit: params.limit,
    ...buildFilterQuery(params),
  };

  const res = await api.get('/api/audit-logs', {
    params: query,
    signal: options?.signal,
  });

  return unwrapAuditLogsResponse(res.data);
}

// Loads counts for the whole filtered result set (not just the current page).
export async function getAuditLogsSummary(
  params: AuditLogsFilters,
  options?: { signal?: AbortSignal }
): Promise<AuditLogsSummary> {
  const res = await api.get('/api/audit-logs/summary', {
    params: buildFilterQuery(params),
    signal: options?.signal,
  });

  const record = asRecord(unwrapData<unknown>(res.data) ?? res.data);
  const total = record?.total;
  const last24h = record?.last24h;
  const failures = record?.failures;
  if (typeof total !== 'number' || typeof last24h !== 'number' || typeof failures !== 'number') {
    throw new Error('Unexpected audit logs summary response format');
  }
  return { total, last24h, failures };
}
