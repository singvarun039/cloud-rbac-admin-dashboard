import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('../../src/api/client', () => ({ api }));

import { archiveProject, createProject, getProjects, updateProject } from '../../src/api/projects';

const PROJECT = {
  id: 'p-1',
  name: 'Apollo',
  ownerId: null,
  isArchived: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('projects API', () => {
  beforeEach(() => Object.values(api).forEach((fn) => fn.mockReset()));

  it('lists with only the filters that are set', async () => {
    api.get.mockResolvedValue({
      data: {
        ok: true,
        data: { items: [PROJECT], meta: { page: 1, limit: 10, total: 1, hasNext: false } },
      },
    });

    const res = await getProjects({
      page: 2,
      limit: 10,
      search: '  apo ',
      ownerId: '',
      includeArchived: false,
    });

    expect(api.get).toHaveBeenCalledWith('/api/projects', {
      params: { page: 2, limit: 10, search: 'apo', includeArchived: false },
      signal: undefined,
    });
    expect(res.data).toEqual([PROJECT]);
  });

  it('creates a project and unwraps it from the envelope', async () => {
    api.post.mockResolvedValue({ data: { ok: true, data: { project: PROJECT } } });

    await expect(createProject({ name: 'Apollo' })).resolves.toEqual(PROJECT);
    expect(api.post).toHaveBeenCalledWith('/api/projects', { name: 'Apollo' });
  });

  it('patches a project, passing null to clear the owner', async () => {
    api.patch.mockResolvedValue({ data: { ok: true, data: { project: PROJECT } } });

    await updateProject('p-1', { ownerId: null });

    expect(api.patch).toHaveBeenCalledWith('/api/projects/p-1', { ownerId: null });
  });

  it('archives with DELETE', async () => {
    api.delete.mockResolvedValue({ data: { ok: true, data: { success: true } } });

    await archiveProject('p-1');

    expect(api.delete).toHaveBeenCalledWith('/api/projects/p-1');
  });

  it('rejects a write response without a project', async () => {
    api.post.mockResolvedValue({ data: { ok: true, data: {} } });

    await expect(createProject({ name: 'Apollo' })).rejects.toThrow('Unexpected project response');
  });
});
