import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditLogRow } from '../../src/api/auditLogs';
import { useAuditLogsPage } from '../../src/pages/AuditLogs/useAuditLogsPage';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  getAuditLogs: vi.fn(),
  getAuditLogsSummary: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../src/auth/useAuth', () => ({ useAuth: () => mocks.useAuth() }));
vi.mock('../../src/api/auditLogs', () => ({
  getAuditLogs: mocks.getAuditLogs,
  getAuditLogsSummary: mocks.getAuditLogsSummary,
}));
vi.mock('../../src/components/ui/use-toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-12T12:00:00Z');

function row(id: string, action: string, ageMs: number): AuditLogRow {
  return {
    id,
    action,
    createdAt: new Date(NOW - ageMs).toISOString(),
    actorUserId: null,
    entityType: 'user',
    entityId: null,
    requestId: `req-${id}`,
    meta: null,
  };
}

const ROWS = [
  row('1', 'AUTH_LOGIN_SUCCESS', 1 * HOUR),
  row('2', 'AUTH_LOGIN_FAILURE', 5 * HOUR),
  row('3', 'USER_UPDATE_FAILURE', 30 * HOUR),
  { ...row('4', 'ROLE_CREATE', 0), createdAt: 'not-a-date' },
];

const DEFAULT_QUERY = {
  page: 1,
  limit: 10,
  action: 'ALL',
  actorUserId: '',
  actorEmail: '',
  dateFrom: undefined,
  dateTo: undefined,
  entityType: '',
  entityId: '',
  requestId: '',
};

function logsResponse(total: number, data: AuditLogRow[] = ROWS) {
  return { data, meta: { page: 1, limit: 10, total, hasNext: total > 10 } };
}

type Result = { current: ReturnType<typeof useAuditLogsPage> };

async function renderLoaded() {
  const hook = renderHook(() => useAuditLogsPage());
  await waitFor(() => expect(mocks.getAuditLogs).toHaveBeenCalled());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

async function requestsSince(result: Result, from = 0) {
  await new Promise((r) => setTimeout(r, 20));
  await waitFor(() => expect(result.current.loading).toBe(false));
  return mocks.getAuditLogs.mock.calls.slice(from).map((c) => c[0]);
}

describe('useAuditLogsPage', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset());
    mocks.getAuditLogs.mockResolvedValue(logsResponse(23));
    mocks.getAuditLogsSummary.mockResolvedValue({ total: 23, last24h: 7, failures: 4 });
    mocks.useAuth.mockReturnValue({ permissions: ['audit.read'] });
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not fetch without audit.read', async () => {
    mocks.useAuth.mockReturnValue({ permissions: ['users.read'] });
    const { result } = renderHook(() => useAuditLogsPage());

    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.canReadAuditLogs).toBe(false);
    expect(mocks.getAuditLogs).not.toHaveBeenCalled();
  });

  it('loads page 1 with default filters on mount', async () => {
    const { result } = await renderLoaded();

    expect(mocks.getAuditLogs).toHaveBeenCalledTimes(1);
    expect(mocks.getAuditLogs).toHaveBeenCalledWith(DEFAULT_QUERY, {
      signal: expect.any(AbortSignal),
    });
    expect(result.current.items).toEqual(ROWS);
    expect(result.current).toMatchObject({ total: 23, totalPages: 3, hasNext: true });
  });

  it('takes the last-24h and failure counts from the summary, not the current page', async () => {
    const { result } = await renderLoaded();
    await waitFor(() => expect(result.current.summaryLoading).toBe(false));

    // The page holds 2 recent rows and 2 failures; the summary covers all 23 events.
    expect(result.current.last24hCount).toBe(7);
    expect(result.current.failureCount).toBe(4);
    const filters: Record<string, unknown> = { ...DEFAULT_QUERY };
    delete filters.page;
    delete filters.limit;
    expect(mocks.getAuditLogsSummary).toHaveBeenCalledWith(filters, {
      signal: expect.any(AbortSignal),
    });
  });

  it('reloads the summary when filters are applied, but not when paging', async () => {
    const { result } = await renderLoaded();
    await waitFor(() => expect(mocks.getAuditLogsSummary).toHaveBeenCalledTimes(1));

    act(() => result.current.setPage(2));
    await requestsSince(result);
    expect(mocks.getAuditLogsSummary).toHaveBeenCalledTimes(1);

    act(() => result.current.setActionInput('LOGIN_FAILURE'));
    act(() => result.current.onApplyFilters());
    await waitFor(() => expect(mocks.getAuditLogsSummary).toHaveBeenCalledTimes(2));
    expect(mocks.getAuditLogsSummary.mock.calls[1][0]).toMatchObject({ action: 'LOGIN_FAILURE' });
  });

  it('shows no counts when the summary fails, while the table still loads', async () => {
    mocks.getAuditLogsSummary.mockRejectedValue(new Error('summary down'));
    const { result } = await renderLoaded();
    await waitFor(() => expect(result.current.summaryLoading).toBe(false));

    expect(result.current.last24hCount).toBeNull();
    expect(result.current.failureCount).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.items).toEqual(ROWS);
  });

  it('does not refetch while typing into filter inputs', async () => {
    const { result } = await renderLoaded();

    act(() => {
      result.current.setActionInput('AUTH_LOGIN_FAILURE');
      result.current.setActorEmailInput('eve@example.com');
    });

    expect(await requestsSince(result, 1)).toEqual([]);
  });

  it('applies every filter input with a single request on page 1', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPage(3));
    await requestsSince(result);
    const before = mocks.getAuditLogs.mock.calls.length;

    act(() => {
      result.current.setActionInput('AUTH_LOGIN_FAILURE');
      result.current.setActorEmailInput('eve@example.com');
      result.current.setRequestIdInput('req-9');
      result.current.setDateFromInput('2026-12-01');
      result.current.setDateToInput('2026-12-10');
      result.current.setActorUserIdInput('u-9');
      result.current.setEntityTypeInput('role');
      result.current.setEntityIdInput('r-9');
    });
    act(() => result.current.onApplyFilters());

    expect(await requestsSince(result, before)).toEqual([
      {
        page: 1,
        limit: 10,
        action: 'AUTH_LOGIN_FAILURE',
        actorUserId: 'u-9',
        actorEmail: 'eve@example.com',
        dateFrom: '2026-12-01',
        dateTo: '2026-12-10',
        entityType: 'role',
        entityId: 'r-9',
        requestId: 'req-9',
      },
    ]);
  });

  it('refetches on Apply even when nothing changed, and on later page changes', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.onApplyFilters());
    expect(await requestsSince(result, 1)).toEqual([DEFAULT_QUERY]);

    act(() => result.current.setPage(2));
    expect(await requestsSince(result, 2)).toEqual([{ ...DEFAULT_QUERY, page: 2 }]);
  });

  it('resets inputs, applied filters, page size and the advanced panel', async () => {
    const { result } = await renderLoaded();
    act(() => {
      result.current.setActionInput('ROLE_CREATE');
      result.current.setEntityTypeInput('role');
      result.current.setAdvancedOpen(true);
    });
    act(() => result.current.onApplyFilters());
    act(() => result.current.setLimit(50));
    await requestsSince(result);
    const before = mocks.getAuditLogs.mock.calls.length;

    act(() => result.current.onResetFilters());

    expect(await requestsSince(result, before)).toEqual([DEFAULT_QUERY]);
    expect(result.current).toMatchObject({
      actionInput: 'ALL',
      entityTypeInput: '',
      advancedOpen: false,
      limit: 10,
    });
  });

  it('exposes the API error message on failure', async () => {
    mocks.getAuditLogs.mockRejectedValue(new Error('audit service down'));
    const { result } = renderHook(() => useAuditLogsPage());

    await waitFor(() => expect(result.current.error).toBe('audit service down'));
    expect(result.current.loading).toBe(false);
  });

  describe('onCopyRequestId', () => {
    function mockClipboard(writeText: (text: string) => Promise<void>) {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn(writeText) },
        configurable: true,
      });
      return navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
    }

    it('copies the request id and confirms with a toast', async () => {
      const writeText = mockClipboard(() => Promise.resolve());
      const { result } = await renderLoaded();

      await act(async () => {
        await result.current.onCopyRequestId('req-1');
      });

      expect(writeText).toHaveBeenCalledWith('req-1');
      expect(mocks.toastSuccess).toHaveBeenCalledWith('Copied', expect.anything());
    });

    it('shows an error toast when the clipboard is unavailable', async () => {
      mockClipboard(() => Promise.reject(new Error('denied')));
      const { result } = await renderLoaded();

      await act(async () => {
        await result.current.onCopyRequestId('req-1');
      });

      expect(mocks.toastError).toHaveBeenCalledWith('Copy failed', expect.anything());
    });
  });
});
