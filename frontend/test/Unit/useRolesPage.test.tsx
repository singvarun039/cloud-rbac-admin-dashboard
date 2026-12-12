import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Role } from '../../src/api/roles';
import { useRolesPage } from '../../src/pages/Roles/useRolesPage';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  getRoles: vi.fn(),
  permanentlyDeleteRole: vi.fn(),
  getRoleRecommendations: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../src/auth/useAuth', () => ({ useAuth: () => mocks.useAuth() }));
vi.mock('../../src/api/roles', () => ({
  getRoles: mocks.getRoles,
  permanentlyDeleteRole: mocks.permanentlyDeleteRole,
}));
vi.mock('../../src/api/roleRecommendations', () => ({
  getRoleRecommendations: mocks.getRoleRecommendations,
}));
vi.mock('../../src/components/ui/use-toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const EDITOR: Role = { id: 'r-1', name: 'Editor', description: null };
const RECOMMENDATIONS = { windowDays: 30, answer: 'Merge Editor and Writer.', sources: [] };

function rolesResponse(total: number, data: Role[] = [EDITOR]) {
  return { data, meta: { page: 1, limit: 10, total, hasNext: total > 10 } };
}

type Result = { current: ReturnType<typeof useRolesPage> };

function setPermissions(permissions: string[]) {
  mocks.useAuth.mockReturnValue({ permissions });
}

async function renderLoaded() {
  const hook = renderHook(() => useRolesPage());
  await waitFor(() => expect(mocks.getRoles).toHaveBeenCalled());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

async function requestsSince(result: Result, from = 0) {
  await new Promise((r) => setTimeout(r, 20));
  await waitFor(() => expect(result.current.loading).toBe(false));
  return mocks.getRoles.mock.calls.slice(from).map((c) => c[0]);
}

describe('useRolesPage', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset());
    mocks.getRoles.mockResolvedValue(rolesResponse(25));
    mocks.permanentlyDeleteRole.mockResolvedValue(undefined);
    mocks.getRoleRecommendations.mockResolvedValue(RECOMMENDATIONS);
    setPermissions(['roles.read', 'roles.write', 'permissions.read']);
  });

  it('derives permission flags', () => {
    setPermissions(['roles.read', 'roles.edit']);
    const { result } = renderHook(() => useRolesPage());

    expect(result.current).toMatchObject({
      canReadRoles: true,
      canWriteRoles: false,
      canEditRoles: true,
      canReadPermissions: false,
    });
  });

  it('does not fetch without roles.read', async () => {
    setPermissions([]);
    renderHook(() => useRolesPage());

    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.getRoles).not.toHaveBeenCalled();
  });

  it('loads page 1 on mount and derives hasNext from the total', async () => {
    const { result } = await renderLoaded();

    expect(mocks.getRoles).toHaveBeenCalledTimes(1);
    expect(mocks.getRoles).toHaveBeenCalledWith(
      { page: 1, limit: 10, search: '' },
      { signal: expect.any(AbortSignal) }
    );
    expect(result.current.roles).toEqual([EDITOR]);
    expect(result.current.totalPages).toBe(3);
    expect(result.current.hasNext).toBe(true);

    act(() => result.current.setPage(3));
    await requestsSince(result);
    expect(result.current.hasNext).toBe(false);
  });

  it('applies the search input with a single request on page 1', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPage(2));
    await requestsSince(result);
    const before = mocks.getRoles.mock.calls.length;

    act(() => result.current.setSearchInput('edit'));
    act(() => result.current.onApplyFilters());

    expect(await requestsSince(result, before)).toEqual([{ page: 1, limit: 10, search: 'edit' }]);
  });

  // Regression: see useUsersPage — a stale skip flag swallowed the next page change.
  it('reloads on Apply with unchanged filters and still fetches on the next page change', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.onApplyFilters());
    expect(await requestsSince(result, 1)).toEqual([{ page: 1, limit: 10, search: '' }]);

    act(() => result.current.setPage(2));
    expect(await requestsSince(result, 2)).toEqual([{ page: 2, limit: 10, search: '' }]);
  });

  it('resets search, page and page size with a single request', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setSearchInput('edit'));
    act(() => result.current.onApplyFilters());
    act(() => result.current.setLimit(50));
    await requestsSince(result);
    const before = mocks.getRoles.mock.calls.length;

    act(() => result.current.onResetFilters());

    expect(await requestsSince(result, before)).toEqual([{ page: 1, limit: 10, search: '' }]);
    expect(result.current.searchInput).toBe('');
  });

  it('exposes the API error message on failure', async () => {
    mocks.getRoles.mockRejectedValue(new Error('roles service down'));
    const { result } = renderHook(() => useRolesPage());

    await waitFor(() => expect(result.current.error).toBe('roles service down'));
  });

  describe('permanent delete', () => {
    async function armAndConfirm(result: Result, confirmText: string) {
      act(() => {
        result.current.setDeleteRole(EDITOR);
        result.current.setDeleteOpen(true);
        result.current.setDeleteConfirmText(confirmText);
      });
      await act(async () => {
        await result.current.onConfirmDelete();
      });
    }

    it('blocks the delete when the typed name does not match', async () => {
      const { result } = await renderLoaded();

      await armAndConfirm(result, 'editor');

      expect(mocks.permanentlyDeleteRole).not.toHaveBeenCalled();
      expect(mocks.toastError).toHaveBeenCalledWith('Delete blocked', expect.anything());
      expect(result.current.deleteOpen).toBe(true);
    });

    it('deletes, closes the dialog and refetches on a matching name', async () => {
      const { result } = await renderLoaded();
      const before = mocks.getRoles.mock.calls.length;

      await armAndConfirm(result, ' Editor ');

      expect(mocks.permanentlyDeleteRole).toHaveBeenCalledWith('r-1');
      expect(result.current.deleteOpen).toBe(false);
      expect(result.current.deleteRole).toBeNull();
      expect(result.current.deleteConfirmText).toBe('');
      expect(result.current.deleting).toBe(false);
      expect(result.current.success).toBe('Role deleted permanently.');
      expect(mocks.getRoles.mock.calls.length).toBeGreaterThan(before);
    });

    it('keeps the dialog open and reports the error when the delete fails', async () => {
      mocks.permanentlyDeleteRole.mockRejectedValue(new Error('Role is still assigned to users.'));
      const { result } = await renderLoaded();

      await armAndConfirm(result, 'Editor');

      expect(result.current.error).toBe('Role is still assigned to users.');
      expect(result.current.deleteOpen).toBe(true);
      expect(result.current.deleting).toBe(false);
    });

    it('does nothing without roles.write', async () => {
      setPermissions(['roles.read', 'roles.edit']);
      const { result } = await renderLoaded();

      await armAndConfirm(result, 'Editor');

      expect(mocks.permanentlyDeleteRole).not.toHaveBeenCalled();
    });
  });

  describe('recommendations', () => {
    it('loads lazily the first time the panel is shown, and only once', async () => {
      const { result } = await renderLoaded();
      expect(mocks.getRoleRecommendations).not.toHaveBeenCalled();

      act(() => result.current.setShowRecommendations(true));
      await waitFor(() => expect(result.current.recommendations).toEqual(RECOMMENDATIONS));
      expect(mocks.getRoleRecommendations).toHaveBeenCalledWith(30, {
        signal: expect.any(AbortSignal),
      });

      act(() => result.current.setShowRecommendations(false));
      act(() => result.current.setShowRecommendations(true));
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.getRoleRecommendations).toHaveBeenCalledTimes(1);
    });

    it('shows the error inline, and toasts only for a user-initiated retry', async () => {
      mocks.getRoleRecommendations.mockRejectedValue(new Error('AI unavailable'));
      const { result } = await renderLoaded();

      act(() => result.current.setShowRecommendations(true));
      await waitFor(() => expect(result.current.recommendationsError).toBe('AI unavailable'));
      expect(result.current.recommendationsLoading).toBe(false);
      expect(mocks.toastError).not.toHaveBeenCalled();

      await act(async () => {
        await result.current.loadRoleRecommendations({ userInitiated: true });
      });
      expect(mocks.toastError).toHaveBeenCalledWith('Role recommendations failed', {
        description: 'AI unavailable',
      });
    });

    it('aborts an in-flight request when a newer one starts, keeping only the newer result', async () => {
      const signals: AbortSignal[] = [];
      let resolveFirst!: (v: unknown) => void;
      mocks.getRoleRecommendations
        .mockImplementationOnce((_d: number, opts: { signal: AbortSignal }) => {
          signals.push(opts.signal);
          return new Promise((r) => (resolveFirst = r));
        })
        .mockImplementationOnce((_d: number, opts: { signal: AbortSignal }) => {
          signals.push(opts.signal);
          return Promise.resolve({ ...RECOMMENDATIONS, answer: 'newer' });
        });
      const { result } = await renderLoaded();

      let first!: Promise<void>;
      act(() => {
        first = result.current.loadRoleRecommendations();
      });
      await act(async () => {
        await result.current.loadRoleRecommendations();
      });
      await act(async () => {
        resolveFirst({ ...RECOMMENDATIONS, answer: 'stale' });
        await first;
      });

      expect(signals[0].aborted).toBe(true);
      expect(result.current.recommendations?.answer).toBe('newer');
      expect(result.current.recommendationsLoading).toBe(false);
    });

    it('aborts an in-flight request on unmount', async () => {
      let signal: AbortSignal | undefined;
      mocks.getRoleRecommendations.mockImplementation((_d: number, opts: { signal: AbortSignal }) => {
        signal = opts.signal;
        return new Promise(() => {});
      });
      const { result, unmount } = await renderLoaded();

      act(() => {
        void result.current.loadRoleRecommendations();
      });
      unmount();

      expect(signal?.aborted).toBe(true);
    });
  });
});
