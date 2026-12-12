import { api } from './client';
import { unwrapData } from '../types/api';

export type Project = {
  id: string;
  name: string;
  ownerId: string | null;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ProjectsResponse = {
  data: Project[];
  meta: {
    page: number;
    limit: number;
    total: number;
    hasNext: boolean;
  };
};

export type GetProjectsParams = {
  page: number;
  limit: number;
  search?: string;
  ownerId?: string;
  includeArchived?: boolean;
};

// Narrows unknown values into plain object records.
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

// Checks whether a value matches the backend's projects list payload.
function isProjectsListData(value: unknown): value is {
  items: Project[];
  meta: ProjectsResponse['meta'];
} {
  if (!value || typeof value !== 'object') return false;
  return 'items' in value && 'meta' in value;
}

// Normalizes backend project list responses into the frontend shape.
function unwrapProjectsResponse(payload: unknown): ProjectsResponse {
  const unwrapped = unwrapData<unknown>(payload) ?? payload;
  if (isProjectsListData(unwrapped)) {
    return {
      data: unwrapped.items,
      meta: unwrapped.meta,
    };
  }

  const record = asRecord(unwrapped);
  if (record && Array.isArray(record.items) && record.meta) {
    return {
      data: record.items as Project[],
      meta: record.meta as ProjectsResponse['meta'],
    };
  }

  throw new Error('Unexpected projects list response format');
}

// Loads a paginated list of projects.
export async function getProjects(
  params: GetProjectsParams,
  options?: { signal?: AbortSignal }
): Promise<ProjectsResponse> {
  const query: Record<string, unknown> = {
    page: params.page,
    limit: params.limit,
  };

  const trimmedSearch = (params.search ?? '').trim();
  if (trimmedSearch) query.search = trimmedSearch;

  const ownerId = (params.ownerId ?? '').trim();
  if (ownerId) query.ownerId = ownerId;

  if (typeof params.includeArchived === 'boolean') {
    query.includeArchived = params.includeArchived;
  }

  const res = await api.get('/api/projects', {
    params: query,
    signal: options?.signal,
  });

  return unwrapProjectsResponse(res.data);
}

// Reads the project out of a `{ ok, data: { project } }` write response.
function unwrapProject(payload: unknown): Project {
  const record = asRecord(unwrapData<unknown>(payload) ?? payload);
  const project = asRecord(record?.project);
  if (!project || typeof project.id !== 'string') {
    throw new Error('Unexpected project response format');
  }
  return project as unknown as Project;
}

export type CreateProjectRequest = {
  name: string;
  ownerId?: string;
};

// Creates a project. Names must be unique among active projects (409 otherwise).
export async function createProject(payload: CreateProjectRequest): Promise<Project> {
  const res = await api.post('/api/projects', payload);
  return unwrapProject(res.data);
}

export type UpdateProjectRequest = {
  name?: string;
  // null clears the owner.
  ownerId?: string | null;
};

// Renames a project or changes its owner. Archived projects return 404.
export async function updateProject(id: string, payload: UpdateProjectRequest): Promise<Project> {
  const res = await api.patch(`/api/projects/${id}`, payload);
  return unwrapProject(res.data);
}

// Archives a project; its name becomes free for reuse.
export async function archiveProject(id: string): Promise<void> {
  await api.delete(`/api/projects/${id}`);
}
