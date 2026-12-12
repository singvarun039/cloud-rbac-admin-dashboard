import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../src/api/users';
import { useUsersPage } from '../../src/pages/Users/useUsersPage';

const mocks = vi.hoisted(() => ({
  useAuth: vi.fn(),
  getUsers: vi.fn(),
}));

vi.mock('../../src/auth/useAuth', () => ({ useAuth: () => mocks.useAuth() }));
vi.mock('../../src/api/users', () => ({
  getUsers: mocks.getUsers,
  deleteUser: vi.fn(),
  permanentlyDeleteUser: vi.fn(),
}));
vi.mock('../../src/components/ui/use-toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const ALICE: User = { id: 'u-1', name: 'Alice', email: 'alice@example.com', status: 'ACTIVE' };

function usersResponse(total: number, data: User[] = [ALICE]) {
  return { data, meta: { page: 1, limit: 10, total, hasNext: total > 10 } };
}

type Result = { current: ReturnType<typeof useUsersPage> };

function setPermissions(permissions: string[]) {
  mocks.useAuth.mockReturnValue({ permissions, user: { id: 'me', email: 'me@x.io', name: 'Me' } });
}

async function renderLoaded() {
  const hook = renderHook(() => useUsersPage());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  await waitFor(() => expect(mocks.getUsers).toHaveBeenCalled());
  return hook;
}

// Waits for in-flight requests to settle, then returns the params of every getUsers call since `from`.
async function requestsSince(result: Result, from = 0) {
  await new Promise((r) => setTimeout(r, 20));
  await waitFor(() => expect(result.current.loading).toBe(false));
  return mocks.getUsers.mock.calls.slice(from).map((c) => c[0]);
}

describe('useUsersPage', () => {
  beforeEach(() => {
    mocks.getUsers.mockReset().mockResolvedValue(usersResponse(35));
    setPermissions(['users.read', 'users.write']);
  });

  it('derives permission flags', () => {
    setPermissions(['users.read', 'users.edit']);
    const { result } = renderHook(() => useUsersPage());

    expect(result.current.canReadUsers).toBe(true);
    expect(result.current.canWriteUsers).toBe(false);
    expect(result.current.canEditUsers).toBe(true);
  });

  it('does not fetch without users.read', async () => {
    setPermissions(['roles.read']);
    const { result } = renderHook(() => useUsersPage());

    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.getUsers).not.toHaveBeenCalled();
    expect(result.current.users).toEqual([]);
  });

  it('loads page 1 on mount and computes the paging summary', async () => {
    const { result } = await renderLoaded();

    expect(mocks.getUsers).toHaveBeenCalledTimes(1);
    expect(mocks.getUsers).toHaveBeenCalledWith(
      { page: 1, limit: 10, search: '', status: 'ALL' },
      { signal: expect.any(AbortSignal) }
    );
    expect(result.current.users).toEqual([ALICE]);
    expect(result.current.total).toBe(35);
    expect(result.current.hasNext).toBe(true);
    expect(result.current.totalPages).toBe(4);
    expect(result.current.showingFrom).toBe(1);
    expect(result.current.showingTo).toBe(10);
  });

  it('fetches again when the page or page size changes', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.setPage(4));
    expect(await requestsSince(result, 1)).toEqual([
      { page: 4, limit: 10, search: '', status: 'ALL' },
    ]);
    expect(result.current.showingFrom).toBe(31);
    expect(result.current.showingTo).toBe(35);

    act(() => result.current.setLimit(20));
    expect((await requestsSince(result, 2)).at(-1)).toMatchObject({ limit: 20 });
  });

  it('applies filter inputs with a single request and returns to page 1', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPage(3));
    await requestsSince(result);
    const before = mocks.getUsers.mock.calls.length;

    act(() => {
      result.current.setSearchInput('ali');
      result.current.setStatusInput('INACTIVE');
    });
    // Typing alone must not trigger a request.
    expect(await requestsSince(result, before)).toEqual([]);

    act(() => result.current.onApplyFilters());

    expect(await requestsSince(result, before)).toEqual([
      { page: 1, limit: 10, search: 'ali', status: 'INACTIVE' },
    ]);
    expect(result.current.page).toBe(1);
  });

  it('keeps applied filters when paging afterwards', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setSearchInput('ali'));
    act(() => result.current.onApplyFilters());
    await requestsSince(result);
    const before = mocks.getUsers.mock.calls.length;

    act(() => result.current.setPage(2));

    expect(await requestsSince(result, before)).toEqual([
      { page: 2, limit: 10, search: 'ali', status: 'ALL' },
    ]);
  });

  // Regression: Apply with unchanged filters used to leave a "skip next auto-fetch"
  // flag set, so the following page change never loaded data.
  it('reloads on Apply with unchanged filters and still fetches on the next page change', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.onApplyFilters());
    expect(await requestsSince(result, 1)).toEqual([
      { page: 1, limit: 10, search: '', status: 'ALL' },
    ]);

    act(() => result.current.setPage(2));
    expect(await requestsSince(result, 2)).toEqual([
      { page: 2, limit: 10, search: '', status: 'ALL' },
    ]);
  });

  it('resets inputs, filters, page and page size with a single request', async () => {
    const { result } = await renderLoaded();
    act(() => {
      result.current.setSearchInput('ali');
      result.current.setStatusInput('INACTIVE');
    });
    act(() => result.current.onApplyFilters());
    act(() => result.current.setLimit(50));
    await requestsSince(result);
    const before = mocks.getUsers.mock.calls.length;

    act(() => result.current.onResetFilters());

    expect(await requestsSince(result, before)).toEqual([
      { page: 1, limit: 10, search: '', status: 'ALL' },
    ]);
    expect(result.current.searchInput).toBe('');
    expect(result.current.statusInput).toBe('ALL');
  });

  it('clears success and error messages when filters are applied', async () => {
    const { result } = await renderLoaded();
    act(() => {
      result.current.setSuccess('done');
      result.current.setError('oops');
    });

    act(() => result.current.onApplyFilters());

    expect(result.current.success).toBeNull();
    await waitFor(() => expect(result.current.error).toBeNull());
  });

  it('exposes the API error message on failure', async () => {
    mocks.getUsers.mockRejectedValue(new Error('users service down'));
    const { result } = renderHook(() => useUsersPage());

    await waitFor(() => expect(result.current.error).toBe('users service down'));
    expect(result.current.loading).toBe(false);
  });

  it('ignores a slow earlier response that resolves after a newer one', async () => {
    let resolveSlow!: (v: unknown) => void;
    mocks.getUsers
      .mockReturnValueOnce(new Promise((r) => (resolveSlow = r)))
      .mockResolvedValueOnce(usersResponse(2, [{ ...ALICE, id: 'page-2-user' }]));
    const { result } = renderHook(() => useUsersPage());

    await act(async () => {
      await result.current.fetchUsers({ page: 2 });
    });
    await act(async () => resolveSlow(usersResponse(99, [{ ...ALICE, id: 'stale-user' }])));

    expect(result.current.users.map((u) => u.id)).toEqual(['page-2-user']);
    expect(result.current.total).toBe(2);
  });

  it('clamps the page when the total shrinks below it', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPage(4));
    await requestsSince(result);

    mocks.getUsers.mockResolvedValue(usersResponse(12));
    await act(async () => {
      await result.current.fetchUsers();
    });

    await waitFor(() => expect(result.current.page).toBe(2));
  });

  describe('roleTextForUser', () => {
    it('summarises role names for the table', () => {
      const { result } = renderHook(() => useUsersPage());
      const text = result.current.roleTextForUser;

      expect(text({ ...ALICE })).toEqual({ text: '—' });
      expect(text({ ...ALICE, roleName: 'Viewer' })).toEqual({ text: 'Viewer' });
      expect(text({ ...ALICE, roles: [{ id: '1', name: 'Admin' }], roleName: 'Viewer' })).toEqual({
        text: 'Admin',
      });
      expect(
        text({
          ...ALICE,
          roles: [
            { id: '1', name: 'Admin' },
            { id: '2', name: ' ' },
            { id: '3', name: 'Editor' },
            { id: '4', name: 'Viewer' },
          ],
        })
      ).toEqual({ text: 'Admin +2', title: 'Admin, Editor, Viewer' });
    });
  });
});
