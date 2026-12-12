import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DashboardSummary } from '../../src/api/dashboard';
import { useDashboardPage } from '../../src/pages/Dashboard/useDashboardPage';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  getDashboardSummary: vi.fn(),
  askAdminAssistant: vi.fn(),
  getAuditInsights: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../src/auth/useAuth', () => ({ useAuth: () => mocks.useAuth() }));
vi.mock('../../src/api/dashboard', () => ({ getDashboardSummary: mocks.getDashboardSummary }));
vi.mock('../../src/api/ai', () => ({ askAdminAssistant: mocks.askAdminAssistant }));
vi.mock('../../src/api/auditInsights', () => ({ getAuditInsights: mocks.getAuditInsights }));
vi.mock('../../src/components/ui/use-toast', () => ({
  toast: { success: vi.fn(), error: mocks.toastError },
}));

const RECENT = Array.from({ length: 7 }, (_, i) => ({
  id: `a-${i}`,
  action: 'USER_UPDATE',
  createdAt: '2026-12-10T10:00:00Z',
}));

const SUMMARY: DashboardSummary = {
  kpis: { usersTotal: 12, projectsTotal: 3, rolesTotal: 4, auditTotalWindow: 250 },
  auditTrend: [
    { date: '2026-12-10', count: 5 },
    { date: 'garbage', count: 2 },
    { date: '2026-12-11', count: 'x' as unknown as number },
  ],
  recentAudit: RECENT,
};

const SUMMARY_WITHOUT_AUDIT: DashboardSummary = {
  kpis: { usersTotal: 12, projectsTotal: 3, rolesTotal: 4, auditTotalWindow: null },
  auditTrend: null,
  recentAudit: null,
};

const INSIGHTS = { windowDays: 14, answer: 'Summary:\nAll quiet.', sources: [] };

async function renderLoaded() {
  const hook = renderHook(() => useDashboardPage());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

describe('useDashboardPage', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset());
    mocks.useAuth.mockReturnValue({ permissions: ['audit.read'] });
    mocks.getDashboardSummary.mockResolvedValue(SUMMARY);
    mocks.getAuditInsights.mockResolvedValue(INSIGHTS);
  });

  describe('summary', () => {
    it('loads the 14-day summary on mount and exposes KPI tiles', async () => {
      const { result } = await renderLoaded();

      expect(mocks.getDashboardSummary).toHaveBeenCalledWith(14, {
        signal: expect.any(AbortSignal),
      });
      expect(result.current.kpis).toEqual([
        { key: 'users', label: 'Total Users', value: 12, loading: false },
        { key: 'projects', label: 'Total Projects', value: 3, loading: false },
        { key: 'roles', label: 'Total Roles', value: 4, loading: false },
        { key: 'audit', label: 'Audit Events (14d)', value: 250, loading: false },
      ]);
    });

    it('marks KPI tiles as loading with null values before the summary arrives', () => {
      mocks.getDashboardSummary.mockReturnValue(new Promise(() => {}));
      const { result } = renderHook(() => useDashboardPage());

      expect(result.current.kpis.every((k) => k.loading && k.value === null)).toBe(true);
    });

    it('builds chart points, dropping malformed entries and keeping unparseable dates as labels', async () => {
      const { result } = await renderLoaded();

      expect(result.current.chartData).toHaveLength(2);
      expect(result.current.chartData?.[0]).toMatchObject({ date: '2026-12-10', count: 5 });
      expect(result.current.chartData?.[0].label).not.toBe('2026-12-10');
      expect(result.current.chartData?.[1]).toEqual({ date: 'garbage', label: 'garbage', count: 2 });
    });

    it('limits recent activity to five rows', async () => {
      const { result } = await renderLoaded();

      expect(result.current.recent?.map((r) => r.id)).toEqual(['a-0', 'a-1', 'a-2', 'a-3', 'a-4']);
    });

    it('returns null chart and recent data when the audit sections are absent', async () => {
      mocks.getDashboardSummary.mockResolvedValue(SUMMARY_WITHOUT_AUDIT);
      const { result } = await renderLoaded();

      expect(result.current.chartData).toBeNull();
      expect(result.current.recent).toBeNull();
    });

    it('shows the error inline on mount, and toasts only for a user-initiated refresh', async () => {
      mocks.getDashboardSummary.mockRejectedValue(new Error('summary down'));
      const { result } = await renderLoaded();

      expect(result.current.error).toBe('summary down');
      expect(mocks.toastError).not.toHaveBeenCalled();

      await act(async () => {
        await result.current.loadSummary({ userInitiated: true });
      });
      expect(mocks.toastError).toHaveBeenCalledWith('Failed to refresh dashboard', {
        description: 'summary down',
      });
    });

    it('aborts the initial summary request on unmount without surfacing an error', async () => {
      let signal: AbortSignal | undefined;
      mocks.getDashboardSummary.mockImplementation((_d: number, opts: { signal: AbortSignal }) => {
        signal = opts.signal;
        return new Promise((_r, reject) =>
          opts.signal.addEventListener('abort', () => reject(new Error('canceled')))
        );
      });
      const { result, unmount } = renderHook(() => useDashboardPage());
      await waitFor(() => expect(signal).toBeDefined());
      const last = result.current;

      unmount();
      await new Promise((r) => setTimeout(r, 0));

      expect(signal?.aborted).toBe(true);
      expect(last.error).toBeNull();
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('ignores a slow earlier response that resolves after a refresh', async () => {
      let resolveSlow!: (v: unknown) => void;
      mocks.getDashboardSummary
        .mockReturnValueOnce(new Promise((r) => (resolveSlow = r)))
        .mockResolvedValueOnce({ ...SUMMARY, kpis: { ...SUMMARY.kpis, usersTotal: 99 } });
      const { result } = renderHook(() => useDashboardPage());

      await act(async () => {
        await result.current.loadSummary();
      });
      await act(async () => resolveSlow({ ...SUMMARY, kpis: { ...SUMMARY.kpis, usersTotal: 1 } }));

      expect(result.current.kpis[0].value).toBe(99);
    });
  });

  describe('audit insights', () => {
    it('loads once when the user has audit.read and the summary includes audit data', async () => {
      const { result } = await renderLoaded();

      await waitFor(() => expect(result.current.auditInsights).toEqual(INSIGHTS));
      expect(mocks.getAuditInsights).toHaveBeenCalledTimes(1);
      expect(mocks.getAuditInsights).toHaveBeenCalledWith(14, { signal: expect.any(AbortSignal) });
      expect(result.current.parsedAuditInsights.summary).toBe('All quiet.');

      await act(async () => {
        await result.current.loadSummary();
      });
      expect(mocks.getAuditInsights).toHaveBeenCalledTimes(1);
    });

    it('does not load without audit.read', async () => {
      mocks.useAuth.mockReturnValue({ permissions: [] });
      await renderLoaded();

      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.getAuditInsights).not.toHaveBeenCalled();
    });

    it('does not load when the summary omits audit data', async () => {
      mocks.getDashboardSummary.mockResolvedValue(SUMMARY_WITHOUT_AUDIT);
      await renderLoaded();

      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.getAuditInsights).not.toHaveBeenCalled();
    });

    it('shows the error inline, and toasts only for a user-initiated retry', async () => {
      mocks.getAuditInsights.mockRejectedValue(new Error('insights down'));
      const { result } = await renderLoaded();

      await waitFor(() => expect(result.current.auditInsightsError).toBe('insights down'));
      expect(result.current.auditInsightsLoading).toBe(false);
      expect(mocks.toastError).not.toHaveBeenCalled();

      await act(async () => {
        await result.current.loadAuditInsights({ userInitiated: true });
      });
      expect(mocks.toastError).toHaveBeenCalledWith('Audit insights failed', {
        description: 'insights down',
      });
    });

    it('aborts an in-flight insights request on unmount', async () => {
      let signal: AbortSignal | undefined;
      mocks.getAuditInsights.mockImplementation((_d: number, opts: { signal: AbortSignal }) => {
        signal = opts.signal;
        return new Promise(() => {});
      });
      const { unmount } = await renderLoaded();
      await waitFor(() => expect(signal).toBeDefined());

      unmount();

      expect(signal?.aborted).toBe(true);
    });
  });

  describe('assistant', () => {
    it('rejects prompts shorter than 5 characters without calling the API', async () => {
      const { result } = await renderLoaded();

      await act(async () => {
        await result.current.submitAssistantPrompt('  hi  ');
      });

      expect(result.current.assistantError).toMatch(/longer question/);
      expect(mocks.askAdminAssistant).not.toHaveBeenCalled();
    });

    it('sends the trimmed prompt and stores the answer and sources', async () => {
      const sources = [{ key: 'kpis', label: 'KPIs', description: 'Summary counts' }];
      mocks.askAdminAssistant.mockResolvedValue({ answer: 'Looks healthy.', sources });
      const { result } = await renderLoaded();

      await act(async () => {
        await result.current.submitAssistantPrompt('  How healthy is access?  ');
      });

      expect(mocks.askAdminAssistant).toHaveBeenCalledWith('How healthy is access?', {
        signal: expect.any(AbortSignal),
      });
      expect(result.current.assistantAnswer).toBe('Looks healthy.');
      expect(result.current.assistantSources).toEqual(sources);
      expect(result.current.assistantLoading).toBe(false);
      expect(result.current.assistantError).toBeNull();
    });

    it('defaults sources to an empty list', async () => {
      mocks.askAdminAssistant.mockResolvedValue({ answer: 'ok' });
      const { result } = await renderLoaded();

      await act(async () => {
        await result.current.submitAssistantPrompt('Any risks today?');
      });

      expect(result.current.assistantSources).toEqual([]);
    });

    it('shows and toasts the error when the assistant fails', async () => {
      mocks.askAdminAssistant.mockRejectedValue(new Error('model overloaded'));
      const { result } = await renderLoaded();

      await act(async () => {
        await result.current.submitAssistantPrompt('Any risks today?');
      });

      expect(result.current.assistantError).toBe('model overloaded');
      expect(result.current.assistantLoading).toBe(false);
      expect(mocks.toastError).toHaveBeenCalledWith('AI assistant failed', {
        description: 'model overloaded',
      });
    });

    it('aborts the previous question when a new one is asked, without surfacing its error', async () => {
      const signals: AbortSignal[] = [];
      mocks.askAdminAssistant
        .mockImplementationOnce((_p: string, opts: { signal: AbortSignal }) => {
          signals.push(opts.signal);
          return new Promise((_r, reject) =>
            opts.signal.addEventListener('abort', () => reject(new Error('aborted')))
          );
        })
        .mockImplementationOnce((_p: string, opts: { signal: AbortSignal }) => {
          signals.push(opts.signal);
          return Promise.resolve({ answer: 'second answer', sources: [] });
        });
      const { result } = await renderLoaded();

      let first!: Promise<void>;
      act(() => {
        first = result.current.submitAssistantPrompt('First question?');
      });
      await act(async () => {
        await result.current.submitAssistantPrompt('Second question?');
        await first;
      });

      expect(signals[0].aborted).toBe(true);
      expect(result.current.assistantAnswer).toBe('second answer');
      expect(result.current.assistantError).toBeNull();
      expect(mocks.toastError).not.toHaveBeenCalled();
    });
  });
});
