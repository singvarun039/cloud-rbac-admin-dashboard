import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectsPage } from '../../src/pages/Projects/useProjectsPage';

const mocks = vi.hoisted(() => ({
  getProjects: vi.fn(),
  archiveProject: vi.fn(),
  getUsers: vi.fn(),
  useAuth: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
const getProjects = mocks.getProjects;

vi.mock('../../src/api/projects', () => ({
  getProjects: mocks.getProjects,
  archiveProject: mocks.archiveProject,
}));
vi.mock('../../src/api/users', () => ({ getUsers: mocks.getUsers }));
vi.mock('../../src/auth/useAuth', () => ({ useAuth: () => mocks.useAuth() }));
vi.mock('../../src/components/ui/use-toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const ADMIN = ['projects.read', 'projects.write', 'projects.edit', 'users.read'];
const USERS = [
  { id: 'u-1', email: 'ada@example.com', name: 'Ada', status: 'ACTIVE' },
  { id: 'u-2', email: 'bob@example.com', name: 'Bob', status: 'ACTIVE' },
];

const PROJECT = { id: 'p-1', name: 'Apollo' };

function projectsResponse(total: number, data: unknown[] = [PROJECT]) {
  return { data, meta: { page: 1, limit: 10, total, hasNext: total > 10 } };
}

type Result = { current: ReturnType<typeof useProjectsPage> };

async function renderLoaded() {
  const hook = renderHook(() => useProjectsPage());
  await waitFor(() => expect(getProjects).toHaveBeenCalled());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

async function requestsSince(result: Result, from = 0) {
  await new Promise((r) => setTimeout(r, 20));
  await waitFor(() => expect(result.current.loading).toBe(false));
  return getProjects.mock.calls.slice(from).map((c) => c[0]);
}

describe('useProjectsPage', () => {
  beforeEach(() => {
    Object.values(mocks).forEach((fn) => fn.mockReset());
    getProjects.mockResolvedValue(projectsResponse(42));
    mocks.getUsers.mockResolvedValue({ data: USERS, meta: { page: 1, limit: 100, total: 2 } });
    mocks.archiveProject.mockResolvedValue(undefined);
    mocks.useAuth.mockReturnValue({ permissions: ADMIN });
  });

  it('loads page 1 on mount and computes the paging summary', async () => {
    const { result } = await renderLoaded();

    expect(getProjects).toHaveBeenCalledTimes(1);
    expect(getProjects).toHaveBeenCalledWith(
      { page: 1, limit: 10 },
      { signal: expect.any(AbortSignal) }
    );
    expect(result.current.projects).toEqual([PROJECT]);
    expect(result.current).toMatchObject({
      total: 42,
      hasNext: true,
      totalPages: 5,
      showingFrom: 1,
      showingTo: 10,
    });
  });

  it('reports an empty range when there are no projects', async () => {
    getProjects.mockResolvedValue(projectsResponse(0, []));
    const { result } = await renderLoaded();

    expect(result.current).toMatchObject({ totalPages: 1, showingFrom: 0, showingTo: 0 });
  });

  it('fetches when the page or page size changes', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.setPage(5));
    expect(await requestsSince(result, 1)).toEqual([{ page: 5, limit: 10 }]);
    expect(result.current.showingFrom).toBe(41);
    expect(result.current.showingTo).toBe(42);

    act(() => result.current.setLimit(50));
    const after = await requestsSince(result, 2);
    expect(after.at(-1)).toEqual({ page: 1, limit: 50 });
  });

  it('aborts the previous request when the page changes quickly', async () => {
    const signals: AbortSignal[] = [];
    getProjects.mockImplementation((_p: unknown, opts: { signal: AbortSignal }) => {
      signals.push(opts.signal);
      return Promise.resolve(projectsResponse(42));
    });
    const { result } = await renderLoaded();

    act(() => result.current.setPage(2));
    act(() => result.current.setPage(3));
    await requestsSince(result);

    expect(signals.at(-2)?.aborted).toBe(true);
    expect(signals.at(-1)?.aborted).toBe(false);
  });

  // Regression: Apply on page 1 used to leave a "skip next auto-fetch" flag set,
  // so clicking page 2 afterwards showed page 1 data under a "page 2" paginator.
  it('reloads on Apply and still fetches on the next page change', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.onApplyFilters());
    expect(await requestsSince(result, 1)).toEqual([{ page: 1, limit: 10 }]);

    act(() => result.current.setPage(2));
    expect(await requestsSince(result, 2)).toEqual([{ page: 2, limit: 10 }]);
  });

  it('applies from a later page with a single request for page 1', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPage(3));
    await requestsSince(result);
    const before = getProjects.mock.calls.length;

    act(() => result.current.onApplyFilters());

    expect(await requestsSince(result, before)).toEqual([{ page: 1, limit: 10 }]);
  });

  it('resets page and page size with a single request', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setLimit(20));
    act(() => result.current.setPage(2));
    await requestsSince(result);
    const before = getProjects.mock.calls.length;

    act(() => result.current.onResetFilters());

    expect(await requestsSince(result, before)).toEqual([{ page: 1, limit: 10 }]);
    expect(result.current.page).toBe(1);
    expect(result.current.limit).toBe(10);
  });

  it('exposes the API error message and ignores cancellations', async () => {
    getProjects.mockRejectedValueOnce(
      Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' })
    );
    const first = renderHook(() => useProjectsPage());
    await new Promise((r) => setTimeout(r, 20));
    expect(first.result.current.error).toBeNull();
    first.unmount();

    getProjects.mockRejectedValue(new Error('projects service down'));
    const { result } = renderHook(() => useProjectsPage());
    await waitFor(() => expect(result.current.error).toBe('projects service down'));
    expect(result.current.loading).toBe(false);
  });

  it('clamps the page when the total shrinks below it', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPage(5));
    await requestsSince(result);

    getProjects.mockResolvedValue(projectsResponse(15));
    await act(async () => {
      await result.current.fetchProjects();
    });

    await waitFor(() => expect(result.current.page).toBe(2));
  });

  it('sends only the filters that are set, and only after Apply', async () => {
    const { result } = await renderLoaded();

    act(() => {
      result.current.setSearchInput('  apollo ');
      result.current.setOwnerInput('u-2');
      result.current.setIncludeArchivedInput(true);
    });
    expect(await requestsSince(result, 1)).toEqual([]);

    act(() => result.current.onApplyFilters());
    expect(await requestsSince(result, 1)).toEqual([
      { page: 1, limit: 10, search: 'apollo', ownerId: 'u-2', includeArchived: true },
    ]);

    act(() => result.current.onResetFilters());
    expect((await requestsSince(result, 2)).at(-1)).toEqual({ page: 1, limit: 10 });
    expect(result.current).toMatchObject({
      searchInput: '',
      ownerInput: 'ALL',
      includeArchivedInput: false,
    });
  });

  it('shows owner emails when users can be read, and raw ids otherwise', async () => {
    const { result } = await renderLoaded();
    await waitFor(() => expect(result.current.users).toEqual(USERS));

    expect(result.current.ownerLabel('u-1')).toBe('ada@example.com');
    expect(result.current.ownerLabel('gone')).toBe('gone');
    expect(result.current.ownerLabel(null)).toBe('-');
  });

  it('does not load users without users.read', async () => {
    mocks.useAuth.mockReturnValue({ permissions: ['projects.read'] });
    const { result } = await renderLoaded();

    expect(mocks.getUsers).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ canWriteProjects: false, canEditProjects: false });
  });

  it('derives write and edit rights from permissions', async () => {
    mocks.useAuth.mockReturnValue({ permissions: ['projects.read', 'projects.edit'] });
    const { result } = await renderLoaded();

    expect(result.current).toMatchObject({ canWriteProjects: false, canEditProjects: true });
  });

  it('archives the chosen project, reloads and confirms', async () => {
    const { result } = await renderLoaded();
    const before = getProjects.mock.calls.length;

    act(() => result.current.requestArchive({ id: 'p-1', name: 'Apollo' } as never));
    expect(result.current.archiveOpen).toBe(true);

    await act(async () => {
      await result.current.onConfirmArchive();
    });

    expect(mocks.archiveProject).toHaveBeenCalledWith('p-1');
    expect(getProjects.mock.calls.length).toBeGreaterThan(before);
    expect(result.current).toMatchObject({
      archiveOpen: false,
      archiveProject: null,
      success: 'Project archived.',
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Project archived');
  });

  it('shows the API error when archiving fails', async () => {
    mocks.archiveProject.mockRejectedValue(new Error('Project not found'));
    const { result } = await renderLoaded();

    act(() => result.current.requestArchive({ id: 'p-1', name: 'Apollo' } as never));
    await act(async () => {
      await result.current.onConfirmArchive();
    });

    expect(result.current.error).toBe('Project not found');
    expect(result.current.archiveOpen).toBe(false);
    expect(mocks.toastError).toHaveBeenCalled();
  });

  it('closes the form and reloads page 1 after a create', async () => {
    const { result } = await renderLoaded();
    act(() => result.current.setPage(3));
    await requestsSince(result);
    act(() => result.current.openCreate());
    expect(result.current).toMatchObject({ formOpen: true, editingProject: null });

    await act(async () => {
      await result.current.onSaved('create');
    });

    expect(result.current).toMatchObject({ formOpen: false, page: 1, success: 'Project created.' });
    expect(getProjects.mock.calls.at(-1)?.[0]).toMatchObject({ page: 1 });
  });
});
