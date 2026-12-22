import type { BriefConflictDto, JobDto, RequirementDto } from '@retake/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  FileText,
  Lock,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { BriefProgress } from '../briefs/BriefProgress';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { StepProgress } from '@/components/ui/StepProgress';
import { ApiClientError, apiClient, createIdempotencyKey } from '@/lib/api-client';
import { formatNumber, formatShortDate } from '@/lib/format';
import { RequirementRowCard, type EditableRequirementRow } from './RequirementRowCard';

function sortByPriority(rows: EditableRequirementRow[]): EditableRequirementRow[] {
  return [...rows].sort((a, b) =>
    a.priority === b.priority ? 0 : a.priority === 'mandatory' ? -1 : 1,
  );
}

function toEditableRow(dto: RequirementDto): EditableRequirementRow {
  return {
    clientKey: dto.id,
    id: dto.id,
    label: dto.label,
    rule: dto.rule,
    sourceQuote: dto.sourceQuote,
    sourceLocator: dto.sourceLocator,
    category: dto.category,
    modality: dto.modality,
    priority: dto.priority,
    verificationMode: dto.verificationMode,
    expectedValue: dto.expectedValue,
    expectedUnit: dto.expectedUnit,
    operator: dto.operator,
    provenance: dto.provenance,
    quoteVerified: dto.quoteVerified,
    verificationWarning: dto.verificationWarning,
    matchedParagraphIds: dto.matchedParagraphIds,
  };
}

function createEmptyManualRow(): EditableRequirementRow {
  const key = `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return {
    clientKey: key,
    label: '',
    rule: '',
    sourceQuote: null,
    sourceLocator: null,
    category: 'visual',
    modality: 'visual',
    priority: 'mandatory',
    verificationMode: 'semantic',
    expectedValue: null,
    expectedUnit: null,
    operator: 'present',
    provenance: 'human',
    quoteVerified: false,
    verificationWarning: null,
    matchedParagraphIds: [],
  };
}

function splitRuleIntoTwo(rule: string): [string, string] {
  const semicolonParts = rule.split(/\s*;\s*/).filter((s) => s.trim().length > 0);
  if (semicolonParts.length >= 2) {
    return [semicolonParts[0]!.trim(), semicolonParts.slice(1).join('; ').trim()];
  }
  const sentenceParts = rule.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
  if (sentenceParts.length >= 2) {
    return [sentenceParts[0]!.trim(), sentenceParts.slice(1).join(' ').trim()];
  }
  const andParts = rule.split(/\s+and\s+/i).filter((s) => s.trim().length > 0);
  if (andParts.length >= 2) {
    return [andParts[0]!.trim(), andParts.slice(1).join(' and ').trim()];
  }
  return [rule, rule];
}

export function RequirementsPage() {
  const navigate=useNavigate();
  const { id: campaignId = '', briefId = '' } = useParams<{
    id: string;
    briefId: string;
  }>();
  const queryClient = useQueryClient();

  const campaignQuery = useQuery({
    queryKey: ['campaign', campaignId],
    queryFn: () => apiClient.getCampaign(campaignId),
    enabled: Boolean(campaignId),
  });

  const requirementsQuery = useQuery({
    queryKey: ['brief-requirements', briefId],
    queryFn: () => apiClient.getBriefRequirements(briefId),
    enabled: Boolean(briefId),
  });

  const { state } = useLocation();
  const [formatting, setFormatting] = useState(false);
  const [pollFailure, setPollFailure] = useState(false);
  const originalDialogRef = useRef<HTMLDialogElement>(null);
  const [originalModalOpen, setOriginalModalOpen] = useState(false);
  const [originalViewMode, setOriginalViewMode] = useState<'text' | 'paragraphs'>('text');

  const openOriginalBriefModal = (mode: 'text' | 'paragraphs' = 'text') => {
    setOriginalViewMode(mode);
    setOriginalModalOpen(true);
    const el = originalDialogRef.current;
    if (el && !el.open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    }
  };

  const closeOriginalBriefModal = () => {
    const el = originalDialogRef.current;
    if (el?.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
    }
    setOriginalModalOpen(false);
  };
  const [rows, setRows] = useState<EditableRequirementRow[]>([]);
  const [conflicts, setConflicts] = useState<BriefConflictDto[]>([]);
  const [activeJob, setActiveJob] = useState<JobDto | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [pendingRow, setPendingRow] = useState<EditableRequirementRow | null>(null);
  const addDialog = useRef<HTMLDialogElement>(null);
  const appendedRow = useRef<string | null>(null);

  useEffect(() => {
    if (!appendedRow.current) return;
    const added = document.getElementById(appendedRow.current);
    appendedRow.current = null;
    added?.scrollIntoView?.({ block: 'center' });
    added?.focus({ preventScroll: true });
  }, [rows]);

  const [highlightedParagraphIds, setHighlightedParagraphIds] = useState<string[]>([]);
  const paragraphRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [actionError, setActionError] = useState<{
    code?: string;
    message: string;
  } | null>(state?.enqueueError ? { message: state.enqueueError } : null);
  const [isEnqueuing, setIsEnqueuing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  const data = requirementsQuery.data;

  // Synchronize server state when loaded/reloaded and no unsaved local edits exist
  useEffect(() => {
    if (!data) return;
    if (!hasUnsavedChanges) {
      setRows(sortByPriority(data.requirements.map(toEditableRow)));
      setConflicts(data.conflicts);
    }
    setActiveJob(data.latestJob);
  }, [data, hasUnsavedChanges]);

  // Poll active extraction job every 2s while visible, slowing down on background/errors
  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.state !== 'queued' && activeJob.state !== 'running') {
      return;
    }

    let cancelled = false;
    let timerId: number | undefined;
    let consecutiveErrors = 0;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(() => void poll(), delayMs);
    };

    const poll = async () => {
      try {
        const res = await apiClient.getJob(activeJob.id);
        if (cancelled) return;
        consecutiveErrors = 0;
        setPollFailure(false);
        setFormatting(res.job.state === 'succeeded');
        setActiveJob(res.job);

        if (
          res.job.state === 'succeeded' ||
          res.job.state === 'failed' ||
          res.job.state === 'cancelled'
        ) {
          // Keep the final state readable while the saved checklist loads.
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['brief-requirements', briefId] }),
            res.job.state === 'succeeded'
              ? new Promise((resolve) => window.setTimeout(resolve, 550))
              : Promise.resolve(),
          ]);
          setFormatting(false);
          await queryClient.invalidateQueries({ queryKey: ['brief', briefId] });
          await queryClient.invalidateQueries({ queryKey: ['campaign', campaignId] });
          return;
        }

        const nextDelay = document.visibilityState === 'visible' ? 2000 : 6000;
        scheduleNext(nextDelay);
      } catch {
        if (cancelled) return;
        consecutiveErrors += 1;
        if (consecutiveErrors >= 2) setPollFailure(true);
        scheduleNext(Math.min(6000, 2000 * consecutiveErrors));
      }
    };

    const initialDelay = document.visibilityState === 'visible' ? 2000 : 6000;
    scheduleNext(initialDelay);

    return () => {
      cancelled = true;
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    };
  }, [activeJob, briefId, campaignId, queryClient]);

  const brief = data?.brief;
  const isConfirmed = brief?.status === 'confirmed';
  const isJobActive =
    activeJob !== null && (activeJob.state === 'queued' || activeJob.state === 'running');
  const unresolvedConflictsCount = conflicts.filter((c) => c.status === 'unresolved').length;

  const handleLocateSource = (row: EditableRequirementRow) => {
    let targetIds = row.matchedParagraphIds;
    if (targetIds.length === 0 && row.sourceQuote && brief) {
      const needle = row.sourceQuote.trim().toLowerCase();
      targetIds = brief.paragraphs
        .filter((p) => p.text.toLowerCase().includes(needle))
        .map((p) => p.id);
    }
    setHighlightedParagraphIds(targetIds);
    openOriginalBriefModal(targetIds.length > 0 && (brief?.paragraphs.length ?? 0) > 0 ? 'paragraphs' : 'text');
    const firstId = targetIds[0];
    if (firstId) {
      requestAnimationFrame(() => {
        paragraphRefs.current[firstId]?.scrollIntoView?.({
          behavior: 'smooth',
          block: 'nearest',
        });
      });
    }
  };

  const handleStartExtraction = async () => {
    if (!briefId || isEnqueuing || isConfirmed) return;
    setActionError(null);
    setIsEnqueuing(true);
    try {
      const res = await apiClient.enqueueBriefExtraction(briefId, createIdempotencyKey());
      setActiveJob(res.job);
    } catch (err) {
      setActionError({
        ...(err instanceof ApiClientError ? { code: err.code } : {}),
        message:
          err instanceof Error
            ? err.message
            : 'Could not start extraction. You can retry or add requirements manually.',
      });
    } finally {
      setIsEnqueuing(false);
    }
  };

  const handleUpdateRow = (clientKey: string, updated: EditableRequirementRow) => {
    setRows((prev) => sortByPriority(prev.map((r) => (r.clientKey === clientKey ? updated : r))));
    setHasUnsavedChanges(true);
  };

  const handleSplitRow = (clientKey: string) => {
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.clientKey === clientKey);
      if (idx === -1) return prev;
      const target = prev[idx]!;
      const [firstRule, secondRule] = splitRuleIntoTwo(target.rule);
      const splitSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      const firstRow: EditableRequirementRow = {
        ...target,
        rule: firstRule,
        provenance: target.provenance === 'human' ? 'human' : 'ai_edited',
      };
      const secondRow: EditableRequirementRow = {
        ...target,
        clientKey: `split_${splitSuffix}`,
        id: undefined,
        label: `${target.label} (part 2)`.slice(0, 120),
        rule: secondRule,
        provenance: target.provenance === 'human' ? 'human' : 'ai_edited',
      };

      const next = [...prev];
      next.splice(idx, 1, firstRow, secondRow);
      return next;
    });
    setHasUnsavedChanges(true);
  };

  const handleRemoveRow = (clientKey: string) => {
    setRows((prev) => prev.filter((r) => r.clientKey !== clientKey));
    setHasUnsavedChanges(true);
  };

  const handleMoveRow = (clientKey: string, direction: 'up' | 'down') => {
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.clientKey === clientKey);
      if (idx === -1) return prev;
      const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= prev.length) return prev;
      const next = [...prev];
      const temp = next[idx]!;
      next[idx] = next[swapIdx]!;
      next[swapIdx] = temp;
      return next;
    });
    setHasUnsavedChanges(true);
  };

  const handleAddManualRow = () => {
    setPendingRow(createEmptyManualRow());
    addDialog.current?.showModal();
  };

  const closeAddDialog = () => {
    addDialog.current?.close();
    setPendingRow(null);
  };

  const applyManualRow = (key: string, updated: EditableRequirementRow) => {
    closeAddDialog();
    appendedRow.current = 'requirement-' + key;
    setRows((prev) => sortByPriority([...prev, updated]));
    setHasUnsavedChanges(true);
  };

  const persistEdits = async (): Promise<number | null> => {
    if (!brief) return null;
    setActionError(null);
    setIsSaving(true);
    try {
      const res = await apiClient.patchBriefRequirements(brief.id, {
        expectedRevision: brief.requirementsRevision,
        requirements: rows.map((r) => ({
          ...(r.id ? { id: r.id } : {}),
          label: r.label,
          rule: r.rule,
          sourceQuote: r.sourceQuote,
          sourceLocator: r.sourceLocator,
          category: r.category,
          modality: r.modality,
          priority: r.priority,
          verificationMode: r.verificationMode,
          expectedValue: r.expectedValue,
          expectedUnit: r.expectedUnit,
          operator: r.operator,
          provenance: r.provenance,
        })),
        conflicts: conflicts.map((c) => ({
          id: c.id,
          status: c.status,
          resolutionNote: c.resolutionNote,
        })),
      });

      queryClient.setQueryData(['brief-requirements', briefId], res);
      setRows(res.requirements.map(toEditableRow));
      setConflicts(res.conflicts);
      setHasUnsavedChanges(false);
      return res.brief.requirementsRevision;
    } catch (err) {
      setActionError({
        ...(err instanceof ApiClientError ? { code: err.code } : {}),
        message: err instanceof Error ? err.message : 'Could not save requirements edits.',
      });
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirm = async () => {
    if (!brief || isConfirmed || isConfirming) return;
    setActionError(null);

    let revisionToConfirm = brief.requirementsRevision;
    if (hasUnsavedChanges) {
      const savedRevision = await persistEdits();
      if (savedRevision === null) {
        return;
      }
      revisionToConfirm = savedRevision;
    }

    setIsConfirming(true);
    try {
      const res = await apiClient.confirmBriefRequirements(
        brief.id,
        { expectedRevision: revisionToConfirm },
        createIdempotencyKey(),
      );
      queryClient.setQueryData(['brief-requirements', briefId], res);
      setRows(res.requirements.map(toEditableRow));
      setConflicts(res.conflicts);
      setHasUnsavedChanges(false);
      await queryClient.invalidateQueries({ queryKey: ['brief', briefId] });
      await queryClient.invalidateQueries({ queryKey: ['campaign', campaignId] });
      navigate('/campaigns/'+campaignId+'/briefs/'+briefId+'/video');
    } catch (err) {
      setActionError({
        ...(err instanceof ApiClientError ? { code: err.code } : {}),
        message: err instanceof Error ? err.message : 'Could not confirm requirements.',
      });
    } finally {
      setIsConfirming(false);
    }
  };

  const pending = activeJob ?? data?.latestJob;
  if (
    !requirementsQuery.error &&
    (requirementsQuery.isLoading ||
      isEnqueuing ||
      formatting ||
      pending?.state === 'queued' ||
      pending?.state === 'running')
  ) {
    const format = formatting || pending?.stepLabel === 'Formatting requirements';
    return (
      <div className="mx-auto max-w-2xl py-8">
        <BriefProgress
          step={format ? 2 : 1}
          file={brief?.originalFilename || state?.filename || 'Campaign brief'}
        />
        {activeJob?.state === 'queued' && (
          <p className="mt-3 text-center text-[13px] text-secondary">Queued for extraction</p>
        )}
        {pollFailure && (
          <p role="alert" className="mt-4 text-center text-[13px] text-[var(--danger-text)]">
            Connection interrupted. Retrying automatically.
          </p>
        )}
        <Link
          className="block py-4 text-center text-[14px] font-medium text-accent-text hover:underline"
          to={'/campaigns/' + campaignId + '/briefs/' + briefId}
        >
          Back to saved brief
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full space-y-5">
      <div className="flex items-center justify-between gap-4">
        <Link
          to={`/campaigns/${campaignId}/briefs/${briefId}`}
          className="inline-flex items-center gap-1.5 min-h-[44px] text-[14px] font-medium text-secondary hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg px-2 -ml-2"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to brief
        </Link>
      </div>

      <StepProgress
        current="Requirements"
        campaignId={campaignId}
        briefId={briefId}
        canAccessRequirements={true}
        isRequirementsConfirmed={isConfirmed}
      />

      {requirementsQuery.isLoading ? (
        <div className="studio-surface rounded-[14px] p-8 text-center text-[14px] text-secondary">
          Loading brief requirements…
        </div>
      ) : null}

      {requirementsQuery.error ? (
        <Alert
          tone="error"
          title="Could not load requirements"
          actions={
            <Button variant="secondary" onClick={() => void requirementsQuery.refetch()}>
              Retry
            </Button>
          }
        >
          <p>
            {requirementsQuery.error instanceof Error
              ? requirementsQuery.error.message
              : 'Unable to load brief requirements.'}
          </p>
        </Alert>
      ) : null}

      {brief ? (
        <>
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-ink">
                  Requirements
                </h1>
                {campaignQuery.data?.campaign.title ? (
                  <span className="max-w-full truncate rounded-md bg-subtle border border-line-subtle px-2.5 py-0.5 text-[12px] font-medium text-secondary tabular-nums">
                    {campaignQuery.data.campaign.title}
                  </span>
                ) : null}
              </div>
              <p className="text-[14px] text-secondary">
                {isConfirmed
                  ? 'These requirements are ready for video review.'
                  : 'Edit or add any missing details. Confirming saves and locks this checklist.'}
              </p>
            </div>

            {!isConfirmed ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={() => void handleStartExtraction()}
                  disabled={isEnqueuing || isJobActive || hasUnsavedChanges}
                >
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  {rows.length > 0 ? 'Re-extract requirements' : 'Extract requirements'}
                </Button>
                <Button variant="secondary" onClick={handleAddManualRow}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Add requirement
                </Button>
              </div>
            ) : null}
          </header>

          {!isConfirmed && (
            <dialog
              ref={addDialog}
              aria-labelledby="add-requirement-title"
              onCancel={closeAddDialog}
              className="m-auto w-[calc(100%-1.5rem)] max-w-2xl max-h-[90dvh] rounded-[18px] border border-line-subtle bg-elevated p-5 sm:p-6 text-ink shadow-[var(--shadow-elevated)] backdrop:bg-black/50"
            >
              <div className="flex items-start justify-between gap-3 mb-1.5">
                <h2 id="add-requirement-title" className="text-[18px] font-semibold tracking-tight">
                  Add requirement
                </h2>
                <button
                  type="button"
                  onClick={closeAddDialog}
                  aria-label="Close"
                  title="Close"
                  className="inline-flex h-11 w-11 lg:h-9 lg:w-9 shrink-0 -mr-1.5 -mt-1 items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <p className="mb-4 text-[13px] text-secondary">
                Enter a short label and one precise rule. Apply it to the checklist, then save your
                changes.
              </p>
              {pendingRow && (
                <RequirementRowCard
                  key={pendingRow.clientKey}
                  row={pendingRow}
                  index={rows.length}
                  totalCount={rows.length + 1}
                  isLocked={false}
                  isInitiallyEditing
                  onCancelCreate={closeAddDialog}
                  onUpdate={applyManualRow}
                  onLocateSource={handleLocateSource}
                  onSplit={handleSplitRow}
                  onRemove={handleRemoveRow}
                  onMove={handleMoveRow}
                />
              )}
            </dialog>
          )}

          {isConfirmed ? (
            <Alert tone="success" title="Requirements confirmed">
              <p>
                Confirmed on{' '}
                <span className="font-medium text-ink">
                  {brief.confirmedAt ? formatShortDate(brief.confirmedAt) : 'confirmation'}
                </span>{' '}
                with{' '}
                <span className="tabular-nums font-medium text-ink">
                  {rows.length} {rows.length === 1 ? 'requirement' : 'requirements'}
                </span>
                . You can now upload your video.
              </p>
            </Alert>
          ) : null}

          {activeJob?.state === 'failed' ? (
            <Alert
              tone="error"
              title="Automatic extraction failed"
              actions={
                <>
                  <Button
                    variant="primary"
                    onClick={() => void handleStartExtraction()}
                    disabled={isEnqueuing}
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Retry extraction
                  </Button>
                  <Button variant="secondary" onClick={handleAddManualRow}>
                    Continue manually
                  </Button>
                </>
              }
            >
              <p>
                {/timed out|timeout/i.test(activeJob.failureMessage ?? '') ? 'Requirements extraction timed out. Continue manually or retry.' : 'Continue manually or retry.'}
              </p>
            </Alert>
          ) : null}

          {actionError ? (
            <Alert
              tone="error"
              title="Could not update requirements"
              actions={
                actionError.code === 'REVISION_CONFLICT' ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setHasUnsavedChanges(false);
                      setActionError(null);
                      void requirementsQuery.refetch();
                    }}
                  >
                    Reload latest requirements
                  </Button>
                ) : undefined
              }
            >
              <p>{actionError.message}</p>
            </Alert>
          ) : null}

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => openOriginalBriefModal('text')}
              >
                <FileText className="h-4 w-4" aria-hidden="true" />
                View original brief
              </Button>
            </div>

            <dialog
              ref={originalDialogRef}
              aria-labelledby="original-brief-title"
              onCancel={(e) => {
                e.preventDefault();
                closeOriginalBriefModal();
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) {
                  closeOriginalBriefModal();
                }
              }}
              className="m-auto w-[min(780px,calc(100vw-2rem))] max-w-none max-h-[85vh] p-0 overflow-hidden rounded-[18px] border border-line-subtle bg-elevated text-ink shadow-[var(--shadow-elevated)] backdrop:bg-black/60 backdrop:backdrop-blur-[2px]"
            >
              <div className="flex max-h-[85vh] flex-col overflow-hidden">
                <div className="shrink-0 flex items-start justify-between gap-3 border-b border-line-subtle bg-elevated px-5 sm:px-6 py-4">
                  <div className="min-w-0 space-y-1">
                    <h2
                      id="original-brief-title"
                      className="text-[18px] font-semibold tracking-tight text-ink"
                    >
                      Original brief
                    </h2>
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-secondary tabular-nums">
                      <span>Revision {brief.revision}</span>
                      <span>&middot;</span>
                      <span>
                        {brief.sourceType === 'paste'
                          ? 'Pasted text'
                          : `${brief.sourceType.toUpperCase()}${
                              brief.originalFilename ? ` · ${brief.originalFilename}` : ''
                            }`}
                      </span>
                      <span>&middot;</span>
                      <span>{formatNumber(brief.originalCharacterCount)} characters</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={closeOriginalBriefModal}
                    aria-label="Close"
                    title="Close"
                    className="inline-flex h-11 w-11 lg:h-9 lg:w-9 shrink-0 -mr-1.5 -mt-1 items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-4">
                  {originalModalOpen ? (
                    <>
                      {brief.paragraphs.length > 0 ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex rounded-[10px] border border-line-subtle bg-subtle p-1">
                            <button
                              type="button"
                              aria-pressed={originalViewMode === 'text'}
                              onClick={() => setOriginalViewMode('text')}
                              className={`min-h-[36px] rounded-lg px-3 py-1 text-[13px] font-medium transition-colors ${
                                originalViewMode === 'text'
                                  ? 'bg-surface text-ink shadow-sm'
                                  : 'text-secondary hover:text-ink'
                              }`}
                            >
                              Original text
                            </button>
                            <button
                              type="button"
                              aria-pressed={originalViewMode === 'paragraphs'}
                              onClick={() => setOriginalViewMode('paragraphs')}
                              className={`min-h-[36px] rounded-lg px-3 py-1 text-[13px] font-medium transition-colors tabular-nums ${
                                originalViewMode === 'paragraphs'
                                  ? 'bg-surface text-ink shadow-sm'
                                  : 'text-secondary hover:text-ink'
                              }`}
                            >
                              Paragraphs ({brief.paragraphs.length})
                            </button>
                          </div>
                          {brief.isEdited ? (
                            <span className="rounded-md bg-[var(--warning-subtle)] border border-[var(--warning-border)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--warning-text)]">
                              Showing original unedited text
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {originalViewMode === 'paragraphs' && brief.paragraphs.length > 0 ? (
                        <div
                          role="region"
                          aria-label="Original brief paragraphs"
                          tabIndex={0}
                          className="space-y-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded"
                        >
                          {brief.paragraphs.map((para) => {
                            const isHighlighted = highlightedParagraphIds.includes(para.id);
                            return (
                              <div
                                key={para.id}
                                ref={(el) => {
                                  paragraphRefs.current[para.id] = el;
                                }}
                                className={`rounded-xl border p-3.5 text-[14px] leading-relaxed transition-colors ${
                                  isHighlighted
                                    ? 'border-[var(--accent-border)] bg-accent-subtle text-ink'
                                    : 'border-line-subtle bg-subtle text-ink'
                                }`}
                              >
                                <span className="mr-2 inline-flex items-center rounded bg-surface px-1.5 py-0.5 text-[11px] font-medium text-muted border border-line-subtle tabular-nums">
                                  {para.pageNumber ? `p.${para.pageNumber} · ` : ''}
                                  {para.id}
                                </span>
                                <span className="whitespace-pre-wrap">{para.text}</span>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div
                          role="region"
                          aria-label="Original brief text"
                          tabIndex={0}
                          className="rounded-xl border border-line-subtle bg-subtle p-4 text-[14px] leading-relaxed text-ink whitespace-pre-wrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        >
                          {brief.originalText || brief.text}
                        </div>
                      )}
                    </>
                  ) : null}
                </div>
              </div>
            </dialog>

            <section className="space-y-4">
              {conflicts.length > 0 ? (
                <div className="rounded-[14px] border border-[var(--warning-border)] bg-[var(--warning-subtle)] p-5 space-y-4">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="h-5 w-5 shrink-0 text-[var(--warning-text)] mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="space-y-1">
                      <h2 className="text-[15px] font-semibold text-ink">
                        Conflicting brief instructions ({unresolvedConflictsCount} unresolved)
                      </h2>
                      <p className="text-[13px] text-secondary">
                        Clarify conflicting values below and remove or update the outdated
                        requirement row before confirming.
                      </p>
                    </div>
                  </div>

                  {conflicts.map((conflict) => (
                    <div
                      key={conflict.id}
                      className="studio-surface rounded-xl p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[14px] font-semibold text-ink">
                          {conflict.summary}
                        </p>
                        <span
                          className={`rounded-md px-2.5 py-0.5 text-[11px] font-medium border ${
                            conflict.status === 'resolved'
                              ? 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]'
                              : 'bg-[var(--warning-subtle)] text-[var(--warning-text)] border-[var(--warning-border)]'
                          }`}
                        >
                          {conflict.status === 'resolved' ? 'Resolved' : 'Needs clarification'}
                        </span>
                      </div>
                      <ul className="list-disc pl-5 text-[13px] text-secondary space-y-1">
                        {conflict.quotes.map((q, qIdx) => (
                          <li key={qIdx}>
                            “{q}”{conflict.locators[qIdx] ? ` (${conflict.locators[qIdx]})` : ''}
                          </li>
                        ))}
                      </ul>
                      <p className="text-[13px] font-medium text-ink">{conflict.question}</p>
                      {!isConfirmed ? (
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                          <input
                            type="text"
                            aria-label={`Clarification note for ${conflict.summary}`}
                            value={conflict.resolutionNote ?? ''}
                            onChange={(e) => {
                              const note = e.target.value;
                              setConflicts((prev) =>
                                prev.map((c) =>
                                  c.id === conflict.id ? { ...c, resolutionNote: note || null } : c,
                                ),
                              );
                              setHasUnsavedChanges(true);
                            }}
                            placeholder="Record reviewer clarification…"
                            className="studio-input flex-1 min-h-[44px] sm:min-h-[40px] rounded-[10px] px-3 py-1.5 text-[13px]"
                          />
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setConflicts((prev) =>
                                prev.map((c) =>
                                  c.id === conflict.id
                                    ? {
                                        ...c,
                                        status: c.status === 'resolved' ? 'unresolved' : 'resolved',
                                      }
                                    : c,
                                ),
                              );
                              setHasUnsavedChanges(true);
                            }}
                          >
                            {conflict.status === 'resolved' ? 'Reopen' : 'Mark resolved'}
                          </Button>
                        </div>
                      ) : conflict.resolutionNote ? (
                        <p className="text-[13px] text-secondary">
                          Clarification: {conflict.resolutionNote}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}

              {data && data.openQuestions.length > 0 ? (
                <div className="studio-surface rounded-xl p-4 space-y-2">
                  <h2 className="text-[14px] font-semibold text-ink">Open questions</h2>
                  <ul className="list-disc pl-5 text-[13px] text-secondary space-y-1">
                    {data.openQuestions.map((q, idx) => (
                      <li key={idx}>{q}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {rows.length === 0 && !isJobActive ? (
                <div className="studio-surface rounded-[14px] p-8 text-center space-y-4">
                  <p className="text-[16px] font-medium text-ink">
                    No requirements extracted yet
                  </p>
                  <p className="text-[14px] text-secondary max-w-md mx-auto">
                    Extract the key points from your brief or add a requirement yourself.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <Button
                      variant="primary"
                      onClick={() => void handleStartExtraction()}
                      disabled={isEnqueuing || isConfirmed}
                    >
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      Extract requirements
                    </Button>
                    <Button variant="secondary" onClick={handleAddManualRow} disabled={isConfirmed}>
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      Continue manually
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 items-stretch">
                {rows.map((row, idx) => (
                  <RequirementRowCard
                    key={row.clientKey}
                    row={row}
                    index={idx}
                    totalCount={rows.length}
                    isLocked={isConfirmed}

                    onLocateSource={handleLocateSource}
                    onUpdate={handleUpdateRow}
                    onSplit={handleSplitRow}
                    onRemove={handleRemoveRow}
                    onMove={handleMoveRow}
                  />
                ))}
              </div>

              {!isConfirmed ? (
                <div className="sm:sticky sm:bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 studio-surface rounded-[14px] p-4 shadow-[var(--shadow-elevated)]">
                  <div className="text-[13px] text-secondary tabular-nums">
                    {hasUnsavedChanges
                      ? 'Confirm to save your edits and continue.'
                      : `${rows.length} ${rows.length === 1 ? 'requirement' : 'requirements'} · Revision ${brief.requirementsRevision}`}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      onClick={() => void persistEdits()}
                      disabled={!hasUnsavedChanges || isSaving || isJobActive}
                    >
                      {isSaving ? 'Saving…' : 'Save changes'}
                    </Button>
                    <Button
                      variant="primary"
                      onClick={() => void handleConfirm()}
                      disabled={
                        rows.length === 0 ||
                        unresolvedConflictsCount > 0 ||
                        isConfirming ||
                        isSaving ||
                        isJobActive
                      }
                    >
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      {isConfirming ? 'Confirming…' : 'Confirm requirements & continue'}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--success-border)] bg-[var(--success-subtle)] p-4">
                  <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
                    <Lock className="h-4 w-4 text-[var(--success-text)]" aria-hidden="true" />
                    Checklist confirmed ({rows.length} requirements)
                  </div>
                  <Link
                    to={`/campaigns/${campaignId}/briefs/${briefId}/video`}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-[10px] text-[14px] font-medium bg-[var(--accent)] text-[var(--accent-foreground)] hover:bg-[var(--accent-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                  >
                    Continue to video
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </div>
              )}
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
