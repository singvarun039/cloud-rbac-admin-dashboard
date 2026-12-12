import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../auth/useAuth';
import { getApiErrorMessage } from '../../api/client';
import {
  getAuditLogs,
  getAuditLogsSummary,
  type AuditLogRow,
  type AuditLogsFilters,
  type AuditLogsSummary,
  type GetAuditLogsParams,
} from '../../api/auditLogs';
import { toast } from '../../components/ui/use-toast';
import { isCanceledError } from '../../utils/errors';

const DEFAULT_PAGE_SIZE = 10;

export function useAuditLogsPage() {
  const { permissions } = useAuth();
  const canReadAuditLogs = permissions.includes('audit.read');

  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(DEFAULT_PAGE_SIZE);
  const [actionInput, setActionInput] = useState('ALL');
  const [actorEmailInput, setActorEmailInput] = useState('');
  const [requestIdInput, setRequestIdInput] = useState('');
  const [dateFromInput, setDateFromInput] = useState('');
  const [dateToInput, setDateToInput] = useState('');
  const [actorUserIdInput, setActorUserIdInput] = useState('');
  const [entityTypeInput, setEntityTypeInput] = useState('');
  const [entityIdInput, setEntityIdInput] = useState('');
  const [actionApplied, setActionApplied] = useState('ALL');
  const [actorEmailApplied, setActorEmailApplied] = useState('');
  const [requestIdApplied, setRequestIdApplied] = useState('');
  const [dateFromApplied, setDateFromApplied] = useState('');
  const [dateToApplied, setDateToApplied] = useState('');
  const [actorUserIdApplied, setActorUserIdApplied] = useState('');
  const [entityTypeApplied, setEntityTypeApplied] = useState('');
  const [entityIdApplied, setEntityIdApplied] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [appliedSeq, setAppliedSeq] = useState(0);
  const [items, setItems] = useState<AuditLogRow[]>([]);
  // Counts over the whole filtered result set; null until loaded or if it failed.
  const [summary, setSummary] = useState<AuditLogsSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewOpen, setViewOpen] = useState(false);
  const [selectedLog, setSelectedLog] = useState<AuditLogRow | null>(null);

  const fetchSeqRef = useRef(0);
  const summarySeqRef = useRef(0);

  const totalPages = useMemo(() => Math.max(1, Math.ceil(total / limit)), [limit, total]);
  const showingFrom = useMemo(
    () => (total === 0 ? 0 : (page - 1) * limit + 1),
    [limit, page, total]
  );
  const showingTo = useMemo(
    () => (total === 0 ? 0 : Math.min(page * limit, total)),
    [limit, page, total]
  );

  const last24hCount = summary?.last24h ?? null;
  const failureCount = summary?.failures ?? null;

  const filters = useMemo<AuditLogsFilters>(
    () => ({
      action: actionApplied,
      actorUserId: actorUserIdApplied,
      actorEmail: actorEmailApplied,
      dateFrom: dateFromApplied || undefined,
      dateTo: dateToApplied || undefined,
      entityType: entityTypeApplied,
      entityId: entityIdApplied,
      requestId: requestIdApplied,
    }),
    [
      actionApplied,
      actorEmailApplied,
      actorUserIdApplied,
      dateFromApplied,
      dateToApplied,
      entityIdApplied,
      entityTypeApplied,
      requestIdApplied,
    ]
  );

  const query = useMemo<GetAuditLogsParams>(
    () => ({ page, limit, ...filters }),
    [filters, limit, page]
  );

  const fetchAuditLogs = useCallback(
    async (opts?: { signal?: AbortSignal }) => {
      if (!canReadAuditLogs) return;
      const seq = ++fetchSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await getAuditLogs(query, { signal: opts?.signal });
        if (fetchSeqRef.current !== seq) return;
        setItems(res.data);
        setTotal(res.meta.total);
        setHasNext(Boolean(res.meta.hasNext));
      } catch (err) {
        if (isCanceledError(err)) return;
        if (fetchSeqRef.current !== seq) return;
        setError(getApiErrorMessage(err, 'Failed to load audit logs.'));
      } finally {
        if (fetchSeqRef.current === seq) setLoading(false);
      }
    },
    [canReadAuditLogs, query]
  );

  useEffect(() => {
    if (!canReadAuditLogs) return;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data-fetching effect: sets loading/error as the request starts; the request is aborted on cleanup.
    void fetchAuditLogs({ signal: controller.signal });
    return () => controller.abort();
  }, [canReadAuditLogs, fetchAuditLogs, appliedSeq]);

  // The summary depends on the filters only, so paging does not reload it.
  const fetchSummary = useCallback(
    async (opts?: { signal?: AbortSignal }) => {
      if (!canReadAuditLogs) return;
      const seq = ++summarySeqRef.current;
      setSummaryLoading(true);
      try {
        const res = await getAuditLogsSummary(filters, { signal: opts?.signal });
        if (summarySeqRef.current !== seq) return;
        setSummary(res);
      } catch (err) {
        if (isCanceledError(err)) return;
        if (summarySeqRef.current !== seq) return;
        // The table still works without the counts; the cards show a dash.
        setSummary(null);
      } finally {
        if (summarySeqRef.current === seq) setSummaryLoading(false);
      }
    },
    [canReadAuditLogs, filters]
  );

  useEffect(() => {
    if (!canReadAuditLogs) return;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data-fetching effect: sets loading as the request starts; the request is aborted on cleanup.
    void fetchSummary({ signal: controller.signal });
    return () => controller.abort();
  }, [canReadAuditLogs, fetchSummary, appliedSeq]);

  // Keep the page in range when the total shrinks (adjusting state during render,
  // so the out-of-range page is never committed or fetched).
  if (page > totalPages) setPage(totalPages);

  const onApplyFilters = useCallback(() => {
    setActionApplied(actionInput);
    setActorEmailApplied(actorEmailInput);
    setRequestIdApplied(requestIdInput);
    setDateFromApplied(dateFromInput);
    setDateToApplied(dateToInput);
    setActorUserIdApplied(actorUserIdInput);
    setEntityTypeApplied(entityTypeInput);
    setEntityIdApplied(entityIdInput);
    setPage(1);
    setAppliedSeq((s) => s + 1);
  }, [
    actionInput,
    actorEmailInput,
    actorUserIdInput,
    dateFromInput,
    dateToInput,
    entityIdInput,
    entityTypeInput,
    requestIdInput,
  ]);

  const onResetFilters = useCallback(() => {
    setActionInput('ALL');
    setActorEmailInput('');
    setRequestIdInput('');
    setDateFromInput('');
    setDateToInput('');
    setActorUserIdInput('');
    setEntityTypeInput('');
    setEntityIdInput('');
    setActionApplied('ALL');
    setActorEmailApplied('');
    setRequestIdApplied('');
    setDateFromApplied('');
    setDateToApplied('');
    setActorUserIdApplied('');
    setEntityTypeApplied('');
    setEntityIdApplied('');
    setLimit(DEFAULT_PAGE_SIZE);
    setPage(1);
    setAdvancedOpen(false);
    setAppliedSeq((s) => s + 1);
  }, []);

  const onCopyRequestId = useCallback(async (requestId: string) => {
    try {
      await navigator.clipboard.writeText(requestId);
      toast.success('Copied', { description: 'requestId copied to clipboard.' });
    } catch {
      toast.error('Copy failed', { description: 'Could not copy requestId.' });
    }
  }, []);

  return {
    canReadAuditLogs,
    page,
    setPage,
    limit,
    setLimit,
    actionInput,
    setActionInput,
    actorEmailInput,
    setActorEmailInput,
    requestIdInput,
    setRequestIdInput,
    dateFromInput,
    setDateFromInput,
    dateToInput,
    setDateToInput,
    actorUserIdInput,
    setActorUserIdInput,
    entityTypeInput,
    setEntityTypeInput,
    entityIdInput,
    setEntityIdInput,
    advancedOpen,
    setAdvancedOpen,
    items,
    total,
    hasNext,
    loading,
    error,
    viewOpen,
    setViewOpen,
    selectedLog,
    setSelectedLog,
    totalPages,
    showingFrom,
    showingTo,
    summaryLoading,
    last24hCount,
    failureCount,
    fetchAuditLogs,
    fetchSummary,
    onApplyFilters,
    onResetFilters,
    onCopyRequestId,
  };
}
