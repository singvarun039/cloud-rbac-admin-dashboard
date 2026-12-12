import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../src/api/client', () => ({ api: { get } }));

import { getAuditLogs, getAuditLogsSummary, localDayBoundaryIso } from '../../src/api/auditLogs';

describe('localDayBoundaryIso', () => {
  it('turns a picked day into the UTC instants where that local day starts and ends', () => {
    // Whatever the machine's timezone, the result must be local midnight / 23:59:59.999.
    expect(localDayBoundaryIso('2026-04-10', 'start')).toBe(
      new Date(2026, 3, 10, 0, 0, 0, 0).toISOString()
    );
    expect(localDayBoundaryIso('2026-04-12', 'end')).toBe(
      new Date(2026, 3, 12, 23, 59, 59, 999).toISOString()
    );
  });

  it('passes anything that is not YYYY-MM-DD through unchanged', () => {
    expect(localDayBoundaryIso('2026-04-10T05:00:00Z', 'start')).toBe('2026-04-10T05:00:00Z');
    expect(localDayBoundaryIso('soon', 'end')).toBe('soon');
  });
});

describe('audit log API calls', () => {
  beforeEach(() => get.mockReset());

  it('sends the date range as local-day boundaries and drops empty filters', async () => {
    get.mockResolvedValue({
      data: {
        ok: true,
        data: { items: [], meta: { page: 1, limit: 10, total: 0, hasNext: false } },
      },
    });

    await getAuditLogs({
      page: 1,
      limit: 10,
      action: 'ALL',
      actorEmail: '  ',
      dateFrom: '2026-04-10',
      dateTo: '2026-04-12',
    });

    expect(get).toHaveBeenCalledWith('/api/audit-logs', {
      params: {
        page: 1,
        limit: 10,
        dateFrom: localDayBoundaryIso('2026-04-10', 'start'),
        dateTo: localDayBoundaryIso('2026-04-12', 'end'),
      },
      signal: undefined,
    });
  });

  it('loads the summary with the same filters and no paging', async () => {
    get.mockResolvedValue({ data: { ok: true, data: { total: 9, last24h: 2, failures: 1 } } });

    const summary = await getAuditLogsSummary({ action: 'LOGIN_FAILURE', requestId: '' });

    expect(summary).toEqual({ total: 9, last24h: 2, failures: 1 });
    expect(get).toHaveBeenCalledWith('/api/audit-logs/summary', {
      params: { action: 'LOGIN_FAILURE' },
      signal: undefined,
    });
  });

  it('rejects a malformed summary', async () => {
    get.mockResolvedValue({ data: { ok: true, data: { total: 'many' } } });

    await expect(getAuditLogsSummary({})).rejects.toThrow('Unexpected audit logs summary');
  });
});
