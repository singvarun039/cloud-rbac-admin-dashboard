import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../auth/useAuth';
import { getApiErrorMessage } from '../../api/client';
import {
  archiveProject as archiveProjectApi,
  getProjects,
  type GetProjectsParams,
  type Project,
} from '../../api/projects';
import { getUsers, type User } from '../../api/users';
import { toast } from '../../components/ui/use-toast';
import { isCanceledError } from '../../utils/errors';

// Select value for "any owner" in the owner filter.
export const ALL_OWNERS = 'ALL';

export function useProjectsPage() {
  const { permissions } = useAuth();
  const canWriteProjects = permissions.includes('projects.write');
  const canEditProjects = canWriteProjects || permissions.includes('projects.edit');
  const canReadUsers = permissions.includes('users.read');

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [projects, setProjects] = useState<Project[]>([]);
  const [total, setTotal] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Filter inputs are only sent when Apply is pressed.
  const [searchInput, setSearchInput] = useState('');
  const [ownerInput, setOwnerInput] = useState(ALL_OWNERS);
  const [includeArchivedInput, setIncludeArchivedInput] = useState(false);
  const [search, setSearch] = useState('');
  const [owner, setOwner] = useState(ALL_OWNERS);
  const [includeArchived, setIncludeArchived] = useState(false);

  // Users, for the owner picker and for showing owner emails instead of ids.
  const [users, setUsers] = useState<User[]>([]);

  const [formOpen, setFormOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveProject, setArchiveProject] = useState<Project | null>(null);
  const [archiving, setArchiving] = useState(false);

  // Bumped by Apply/Reset so the auto-fetch effect reloads even when no filter value changed.
  const [reloadSeq, setReloadSeq] = useState(0);

  const fetchSeqRef = useRef(0);

  const totalPages = useMemo(() => Math.max(1, Math.ceil(total / limit)), [limit, total]);
  const showingFrom = useMemo(
    () => (total === 0 ? 0 : (page - 1) * limit + 1),
    [limit, page, total]
  );
  const showingTo = useMemo(
    () => (total === 0 ? 0 : Math.min(page * limit, total)),
    [limit, page, total]
  );

  const fetchProjects = useCallback(
    async (opts?: { signal?: AbortSignal; page?: number; limit?: number }) => {
      const seq = ++fetchSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const params: GetProjectsParams = {
          page: opts?.page ?? page,
          limit: opts?.limit ?? limit,
        };
        if (search.trim()) params.search = search.trim();
        if (owner !== ALL_OWNERS) params.ownerId = owner;
        if (includeArchived) params.includeArchived = true;

        const res = await getProjects(params, { signal: opts?.signal });
        if (fetchSeqRef.current !== seq) return;
        setProjects(res.data);
        setTotal(res.meta.total);
        setHasNext(Boolean(res.meta.hasNext));
      } catch (err) {
        if (isCanceledError(err)) return;
        if (fetchSeqRef.current !== seq) return;
        setError(getApiErrorMessage(err, 'Failed to load projects.'));
      } finally {
        if (fetchSeqRef.current === seq) setLoading(false);
      }
    },
    [includeArchived, limit, owner, page, search]
  );

  useEffect(() => {
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data-fetching effect: sets loading/error as the request starts; the request is aborted on cleanup.
    void fetchProjects({ signal: controller.signal });
    return () => controller.abort();
  }, [fetchProjects, reloadSeq]);

  useEffect(() => {
    if (!canReadUsers) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await getUsers({ page: 1, limit: 100 }, { signal: controller.signal });
        setUsers(res.data);
      } catch {
        // Optional: without it the owner column shows raw ids and the picker is hidden.
      }
    })();
    return () => controller.abort();
  }, [canReadUsers]);

  // Keep the page in range when the total shrinks (adjusting state during render,
  // so the out-of-range page is never committed or fetched).
  if (page > totalPages) setPage(totalPages);

  const ownerLabel = useCallback(
    (ownerId: string | null) => {
      if (!ownerId) return '-';
      const user = users.find((u) => u.id === ownerId);
      return user ? user.email : ownerId;
    },
    [users]
  );

  const onApplyFilters = useCallback(() => {
    setSuccess(null);
    setSearch(searchInput);
    setOwner(ownerInput);
    setIncludeArchived(includeArchivedInput);
    setPage(1);
    setReloadSeq((s) => s + 1);
  }, [includeArchivedInput, ownerInput, searchInput]);

  const onResetFilters = useCallback(() => {
    setSuccess(null);
    setSearchInput('');
    setOwnerInput(ALL_OWNERS);
    setIncludeArchivedInput(false);
    setSearch('');
    setOwner(ALL_OWNERS);
    setIncludeArchived(false);
    setPage(1);
    setLimit(10);
    setReloadSeq((s) => s + 1);
  }, []);

  const openCreate = useCallback(() => {
    setSuccess(null);
    setEditingProject(null);
    setFormOpen(true);
  }, []);

  const openEdit = useCallback((project: Project) => {
    setSuccess(null);
    setEditingProject(project);
    setFormOpen(true);
  }, []);

  const closeForm = useCallback(() => {
    setFormOpen(false);
    setEditingProject(null);
  }, []);

  const onSaved = useCallback(
    async (mode: 'create' | 'edit') => {
      setFormOpen(false);
      setEditingProject(null);
      if (mode === 'create') setPage(1);
      await fetchProjects(mode === 'create' ? { page: 1 } : undefined);
      setSuccess(mode === 'create' ? 'Project created.' : 'Project updated.');
      toast.success(mode === 'create' ? 'Project created' : 'Project updated');
    },
    [fetchProjects]
  );

  const requestArchive = useCallback((project: Project) => {
    setSuccess(null);
    setArchiveProject(project);
    setArchiveOpen(true);
  }, []);

  const onConfirmArchive = useCallback(async () => {
    if (!canWriteProjects || !archiveProject || archiving) return;
    setArchiving(true);
    try {
      await archiveProjectApi(archiveProject.id);
      setArchiveOpen(false);
      setArchiveProject(null);
      await fetchProjects();
      setSuccess('Project archived.');
      toast.success('Project archived');
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Failed to archive project.');
      setArchiveOpen(false);
      setArchiveProject(null);
      setError(msg);
      toast.error('Action failed', { description: msg });
    } finally {
      setArchiving(false);
    }
  }, [archiveProject, archiving, canWriteProjects, fetchProjects]);

  return {
    canWriteProjects,
    canEditProjects,
    page,
    setPage,
    limit,
    setLimit,
    projects,
    total,
    hasNext,
    loading,
    error,
    success,
    searchInput,
    setSearchInput,
    ownerInput,
    setOwnerInput,
    includeArchivedInput,
    setIncludeArchivedInput,
    users,
    ownerLabel,
    formOpen,
    editingProject,
    openCreate,
    openEdit,
    closeForm,
    onSaved,
    archiveOpen,
    setArchiveOpen,
    archiveProject,
    setArchiveProject,
    archiving,
    requestArchive,
    onConfirmArchive,
    totalPages,
    showingFrom,
    showingTo,
    fetchProjects,
    onApplyFilters,
    onResetFilters,
  };
}
