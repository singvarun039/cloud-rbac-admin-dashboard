import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectsPage } from '../../src/pages/Projects/useProjectsPage';

const getProjects = vi.hoisted(() => vi.fn());

vi.mock('../../src/api/projects', () => ({ getProjects }));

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
    getProjects.mockReset().mockResolvedValue(projectsResponse(42));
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
    getProjects.mockRejectedValueOnce(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }));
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
});
