import { BriefMatch } from './BriefMatch';
import { reviewCopy } from '@/lib/review-copy';
import { findingCorrection } from '@retake/contracts';
import type {
  AnalysisRunDto,
  FindingDto,
  FindingVerdict,
  GetRunFindingsResponse,
  OverrideFindingResponse,
} from '@retake/contracts';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Edit3,
  HelpCircle,
  MinusCircle,
  Play,
  RefreshCw,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { apiClient, createIdempotencyKey } from '@/lib/api-client';
import { formatDurationMs, formatShortDate } from '@/lib/format';

export type FindingsFilter = 'all' | 'needs_attention' | 'passed' | 'manual' | 'not_applicable';

const FILTER_OPTIONS: Array<{ id: FindingsFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'needs_attention', label: 'Needs attention' },
  { id: 'passed', label: 'Passed' },
  { id: 'manual', label: 'Manual review' },
  { id: 'not_applicable', label: 'Not applicable' },
];

function formatVerdictBadge(verdict: FindingVerdict): {
  label: string;
  badgeClass: string;
} {
  switch (verdict) {
    case 'satisfied':
      return {
        label: 'Satisfied',
        badgeClass: 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]',
      };
    case 'failed':
      return {
        label: 'Needs changes',
        badgeClass: 'bg-[var(--danger-subtle)] text-[var(--danger-text)] border-[var(--danger-border)]',
      };
    case 'uncertain':
      return {
        label: 'Check needed',
        badgeClass: 'bg-[var(--warning-subtle)] text-[var(--warning-text)] border-[var(--warning-border)]',
      };
    case 'not_applicable':
    default:
      return {
        label: 'Not applicable',
        badgeClass: 'bg-subtle text-secondary border-line-subtle',
      };
  }
}

function formatEvidenceSource(source: FindingDto['evidenceRefs'][number]['source']): string {
  switch (source) {
    case 'gemini_visual':
      return 'Visuals';
    case 'gemini_ocr':
      return 'On-screen text';
    case 'gemini_audio':
      return 'Spoken audio';
    case 'whisper':
      return 'Transcript';
    case 'ffprobe':
    default:
      return 'File details';
  }
}

export interface AssessmentFindingsPanelProps {
  onDraftFindings?: (ids: string[]) => void;
  run: AnalysisRunDto;
  data: GetRunFindingsResponse | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  activeFilter?: FindingsFilter | undefined;
  onFilterChange?: ((filter: FindingsFilter) => void) | undefined;
  selectedFindingId?: string | null | undefined;
  onSelectFinding?: ((findingId: string) => void) | undefined;
  activeFindingIds?: string[] | undefined;
  onJump: (timeMs: number) => void;
  onConflicts: () => void;
  onTriggerAssessment: () => Promise<void>;
  isTriggeringAssessment: boolean;
  onOverrideSaved: (response: OverrideFindingResponse) => Promise<void>;
}

export function AssessmentFindingsPanel({
  onDraftFindings,
  run,
  data,
  isLoading,
  isError,
  error,
  activeFilter,
  onFilterChange,
  selectedFindingId,
  onSelectFinding,
  activeFindingIds = [],
  onJump,
  onConflicts,
  onTriggerAssessment,
  isTriggeringAssessment,
  onOverrideSaved,
}: AssessmentFindingsPanelProps) {
  const [internalFilter, setInternalFilter] = useState<FindingsFilter>('all');
  const filter = activeFilter ?? internalFilter;
  const setFilter = (next: FindingsFilter) => {
    setInternalFilter(next);
    onFilterChange?.(next);
  };
  const [editingFindingId, setEditingFindingId] = useState<string | null>(null);
  const [overrideVerdict, setOverrideVerdict] = useState<FindingVerdict>('satisfied');
  const [overrideReason, setOverrideReason] = useState('');
  const [isSavingOverride, setIsSavingOverride] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const assessmentState = data?.run.stepStates.assessment ?? run.stepStates.assessment;
  const findings = data?.findings ?? [];
  const summary = data?.summary;

  const [checked, setChecked] = useState<string[]>([]);
  const picked = findings.filter((f) => checked.includes('finding:' + f.id));
  const emailItems = picked.flatMap((f) => findingCorrection(f) ?? []);
  const emailPicker = (f: FindingDto) => {
    if (!onDraftFindings) return null;
    const item = findingCorrection(f);
    const id = 'finding:' + f.id;
    return (
      <label
        className="inline-flex min-h-[44px] lg:min-h-[32px] cursor-pointer items-center gap-2 text-[13px] font-medium text-accent-text"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          className="size-4 accent-[var(--accent)]"
          type="checkbox"
          aria-label={(item ? 'Include in email: ' : 'Select requirement: ') + f.requirementLabel}
          checked={checked.includes(id)}
          onChange={(e) =>
            setChecked(
              e.target.checked ? [...checked, id] : checked.filter((value) => value !== id),
            )
          }
        />
        {!item ? 'Select only' : item.clarification ? 'Ask creator to verify' : 'Include in email'}
      </label>
    );
  };
  const filteredFindings = findings.filter((f) => {
    switch (filter) {
      case 'needs_attention':
        return f.effectiveVerdict === 'failed' || f.effectiveVerdict === 'uncertain';
      case 'passed':
        return f.effectiveVerdict === 'satisfied';
      case 'manual':
        return f.override !== null || f.evaluationMode === 'manual_off_video';
      case 'not_applicable':
        return f.effectiveVerdict === 'not_applicable';
      case 'all':
      default:
        return true;
    }
  });

  // Keep the brief order within each priority and show actionable items first.
  const priority = (f: FindingDto) => {
    if (f.effectiveVerdict === 'not_applicable') return 5;
    if (f.effectiveVerdict === 'satisfied') return 4;
    return (
      (f.requirementPriority === 'mandatory' ? 0 : 2) + (f.effectiveVerdict === 'uncertain' ? 1 : 0)
    );
  };
  filteredFindings.sort((a, b) => priority(a) - priority(b));
  const visibleIds = new Set(filteredFindings.map((f) => 'finding:' + f.id));
  const visiblePicked = picked.filter((c) => visibleIds.has('finding:' + c.id)).length;
  const allPicked = visibleIds.size > 0 && visiblePicked === visibleIds.size;
  const timedFindings = filteredFindings.filter((f) =>
    f.evidenceRefs.some((ref) => ref.startMs !== null && Number.isFinite(ref.startMs)),
  );
  const wholeVideoFindings = filteredFindings.filter(
    (f) => !f.evidenceRefs.some((ref) => ref.startMs !== null && Number.isFinite(ref.startMs)),
  );

  const handleOpenOverride = (finding: FindingDto) => {
    setOverrideError(null);
    if (editingFindingId === finding.id) {
      setEditingFindingId(null);
      return;
    }
    setEditingFindingId(finding.id);
    setOverrideVerdict(finding.effectiveVerdict);
    setOverrideReason(finding.override?.reason ?? '');
  };

  const handleSubmitOverride = async (findingId: string) => {
    const trimmed = overrideReason.trim();
    if (!trimmed) return;
    setIsSavingOverride(true);
    setOverrideError(null);
    try {
      const result = await apiClient.overrideFinding(
        findingId,
        { verdict: overrideVerdict, reason: trimmed },
        createIdempotencyKey(),
      );
      setEditingFindingId(null);
      setOverrideReason('');
      await onOverrideSaved(result);
    } catch (err) {
      setOverrideError(err instanceof Error ? err.message : 'Could not save verdict override.');
    } finally {
      setIsSavingOverride(false);
    }
  };

  const handleDeleteOverride = async (finding: FindingDto) => {
    setIsSavingOverride(true);
    setOverrideError(null);
    try {
      const result = await apiClient.overrideFinding(
        finding.id,
        { verdict: finding.verdict, reason: 'Reset to original verdict' },
        createIdempotencyKey(),
      );
      if (editingFindingId === finding.id) {
        setEditingFindingId(null);
        setOverrideReason('');
      }
      await onOverrideSaved(result);
    } catch (err) {
      setOverrideError(err instanceof Error ? err.message : 'Could not remove override.');
    } finally {
      setIsSavingOverride(false);
    }
  };

  if (isLoading && !data) {
    return (
      <div className="space-y-3">
        <div className="h-28 rounded-[14px] bg-surface border border-line-subtle animate-pulse" />
        <div className="h-28 rounded-[14px] bg-surface border border-line-subtle animate-pulse" />
      </div>
    );
  }

  if (isError && !data) {
    return (
      <Alert
        tone="error"
        title="Could not load requirement assessment"
        actions={
          <Button
            variant="secondary"
            disabled={isTriggeringAssessment}
            onClick={() => void onTriggerAssessment()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Run assessment
          </Button>
        }
      >
        <p>{error instanceof Error ? error.message : 'Failed to load findings.'}</p>
      </Alert>
    );
  }

  return (
    <div className="space-y-4">
      {assessmentState === 'failed' ? (
        <Alert
          tone="error"
          title="Requirement assessment failed"
          actions={
            <Button
              variant="primary"
              disabled={isTriggeringAssessment}
              onClick={() => void onTriggerAssessment()}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              {isTriggeringAssessment ? 'Retrying…' : 'Retry requirement assessment'}
            </Button>
          }
        >
          <p>We could not finish matching the video to your requirements.</p>
        </Alert>
      ) : null}

      {assessmentState === 'pending' || assessmentState === 'running' ? (
        <section className="rounded-[14px] border border-[var(--accent-border)] bg-accent-subtle p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Clock className="h-5 w-5 text-accent-text shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="text-[15px] font-semibold text-ink">
                  {assessmentState === 'running'
                    ? 'Assessing confirmed requirements…'
                    : 'Requirement assessment queued'}
                </h2>
                <p className="text-[13px] text-secondary">Matching video to requirements.</p>
              </div>
            </div>

            {assessmentState === 'pending' && findings.length === 0 ? (
              <Button
                variant="primary"
                disabled={isTriggeringAssessment}
                onClick={() => void onTriggerAssessment()}
              >
                {isTriggeringAssessment ? 'Starting…' : 'Run assessment'}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      {summary && assessmentState === 'succeeded' && (
        <BriefMatch summary={summary} onConflicts={onConflicts} />
      )}
      {findings.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center gap-2" aria-label="Filter findings">
            {FILTER_OPTIONS.map((option) => {
              if (
                filter !== option.id &&
                ((option.id === 'manual' &&
                  !findings.some((f) => f.override || f.evaluationMode === 'manual_off_video')) ||
                  (option.id === 'not_applicable' && !summary?.notApplicableCount))
              )
                return null;
              const active = filter === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(option.id)}
                  className={`inline-flex min-h-[44px] lg:min-h-[38px] items-center rounded-[10px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
                    active
                      ? 'border-[var(--accent-border)] bg-accent-subtle text-accent-text'
                      : 'border-line-subtle bg-surface text-secondary hover:text-ink hover:bg-subtle'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          {onDraftFindings && (
            <section
              className="feedback rounded-xl border border-[var(--accent-border)] bg-accent-subtle px-4 py-2"
              aria-label="Email findings"
            >
              <div className="actions">
                <label className="font-medium cursor-pointer text-ink">
                  <input
                    className="size-4 accent-[var(--accent)]"
                    type="checkbox"
                    disabled={!visibleIds.size}
                    checked={allPicked}
                    ref={(el) => {
                      if (el) el.indeterminate = visiblePicked > 0 && !allPicked;
                    }}
                    onChange={() =>
                      setChecked((previous) =>
                        allPicked
                          ? previous.filter((id) => !visibleIds.has(id))
                          : [...new Set([...previous, ...visibleIds])],
                      )
                    }
                  />
                  {filter === 'all'
                    ? 'Select all requirements'
                    : filter === 'needs_attention'
                      ? 'Select all needing attention'
                      : 'Select all shown'}{' '}
                  ({visibleIds.size})
                </label>
                <button
                  className="primary"
                  disabled={!emailItems.length}
                  onClick={() => onDraftFindings(emailItems.map((c) => c.id))}
                >
                  Draft email ({emailItems.length})
                </button>
              </div>
              <p className="text-[12px] text-secondary">
                {picked.length > visiblePicked && (
                  <span>{picked.length - visiblePicked} selected outside this filter. </span>
                )}
                Only items needing attention go into the email. Unconfirmed items become questions.{' '}
                {picked.length > 0 && (
                  <button type="button" className="underline" onClick={() => setChecked([])}>
                    Clear selection
                  </button>
                )}
              </p>
            </section>
          )}
          {overrideError ? (
            <Alert tone="error" title="Could not save verdict override">
              <p>{overrideError}</p>
            </Alert>
          ) : null}

          <div className="space-y-4">
            {filteredFindings.length === 0 ? (
              <div className="studio-surface rounded-[14px] border-dashed p-8 text-center text-[14px] text-secondary">
                {filter === 'needs_attention'
                  ? 'No requirements need attention.'
                  : 'No requirements match this filter.'}
              </div>
            ) : (
              <>
                {timedFindings.length > 0 ? (
                  <section className="space-y-3" aria-label="Timestamped findings">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 items-stretch">
                    {timedFindings.map((finding) => {
                      const badge = formatVerdictBadge(finding.effectiveVerdict);
                      const originalBadge = formatVerdictBadge(finding.verdict);
                      const isEditing = editingFindingId === finding.id;
                      const isSelected = selectedFindingId === finding.id;
                      const isActiveInterval = activeFindingIds.includes(finding.id);
                      const isQuietPassed =
                        finding.effectiveVerdict === 'satisfied' &&
                        !isSelected &&
                        !isActiveInterval;

                      return (
                        <article
                          key={finding.id}
                          data-finding-id={finding.id}
                          data-selected={isSelected ? 'true' : 'false'}
                          data-active-interval={isActiveInterval ? 'true' : 'false'}
                          onClick={() => onSelectFinding?.(finding.id)}
                          className={`rounded-xl border p-3.5 min-h-[260px] flex flex-col justify-between gap-2.5 transition-colors cursor-pointer ${
                            isEditing ? 'sm:col-span-2 ' : ''
                          }${
                            isSelected
                              ? 'border-accent bg-accent-subtle shadow-[0_0_0_1px_var(--accent-border)]'
                              : isActiveInterval
                                ? 'border-[var(--accent-border)] bg-accent-subtle'
                                : isQuietPassed
                                  ? 'border-line-subtle bg-subtle opacity-95'
                                  : 'studio-surface hover:border-line-strong'
                          }`}
                        >
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              {emailPicker(finding)}
                              <div className="flex flex-col items-end gap-1 ml-auto shrink-0">
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-[11px] font-semibold ${badge.badgeClass}`}
                                >
                                  {finding.effectiveVerdict === 'satisfied' ? (
                                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                  ) : finding.effectiveVerdict === 'failed' ? (
                                    <XCircle className="h-3 w-3" aria-hidden="true" />
                                  ) : finding.effectiveVerdict === 'uncertain' ? (
                                    <HelpCircle className="h-3 w-3" aria-hidden="true" />
                                  ) : (
                                    <MinusCircle className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  {badge.label}
                                </span>
                                {finding.override ? (
                                  <span className="text-[11px] font-medium text-muted">
                                    Overridden from {originalBadge.label}
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            <div className="space-y-1 break-words">
                              <h3 className="text-[14px] font-semibold leading-snug text-ink">
                                {finding.requirementLabel}
                              </h3>
                              <p className="text-[13px] leading-snug text-secondary">
                                {reviewCopy(finding.rationale)}
                              </p>
                            </div>
                          </div>

                          <div className="mt-auto space-y-2.5 pt-2.5 border-t border-line-subtle">
                            <div className="flex flex-wrap items-center gap-2">
                            {finding.evidenceRefs
                              .filter((ref) => ref.startMs !== null)
                              .slice(0, 2)
                              .map((ref) => (
                                <button
                                  key={`jmp_${finding.id}_${ref.evidenceId}`}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onJump(ref.startMs!);
                                  }}
                                  className="inline-flex min-h-[44px] lg:min-h-[34px] items-center gap-1 rounded-lg border border-line-subtle bg-subtle px-2.5 py-1 text-[12px] font-medium text-accent-text hover:bg-accent-subtle transition-colors tabular-nums"
                                >
                                  <Play className="h-3 w-3" aria-hidden="true" />
                                  {formatDurationMs(ref.startMs!)}
                                </button>
                              ))}
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenOverride(finding);
                              }}
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                              {isEditing
                                ? 'Cancel'
                                : finding.override
                                  ? 'Edit override'
                                  : 'Override verdict'}
                            </Button>
                            {finding.override ? (
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={isSavingOverride}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteOverride(finding);
                                }}
                                aria-label={`Delete override for ${finding.requirementLabel}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Delete
                              </Button>
                            ) : null}
                            </div>

                            <details
                              className="text-[12px] text-secondary"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <summary className="cursor-pointer select-none font-medium text-accent-text hover:underline">
                                Details
                              </summary>
                              <div className="mt-2 space-y-2.5 rounded-xl border border-line-subtle bg-subtle p-3">
                                <p className="text-[12px] text-secondary">
                                  <span className="font-semibold text-ink">Rule: </span>
                                  {finding.requirementRule}
                                </p>
                          {finding.suggestedFix &&
                          ['failed', 'uncertain'].includes(finding.effectiveVerdict) ? (
                            <div className="rounded-lg border border-[var(--accent-border)] bg-accent-subtle px-3 py-2 space-y-1">
                              <p className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-accent-text">
                                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                                How to improve
                              </p>
                              <p className="text-[13px] text-ink">
                                {reviewCopy(finding.suggestedFix)}
                              </p>
                            </div>
                          ) : null}

                          {finding.conflictNotice ? (
                            <div className="flex items-start gap-2 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-2 text-[13px] text-[var(--warning-text)]">
                              <AlertTriangle
                                className="h-4 w-4 shrink-0 mt-0.5"
                                aria-hidden="true"
                              />
                              <span>{reviewCopy(finding.conflictNotice)}</span>
                            </div>
                          ) : null}

                          {finding.uncertaintyReasons.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {finding.uncertaintyReasons.map((reason, idx) => (
                                <span
                                  key={`u_${finding.id}_${idx}`}
                                  className="rounded-md bg-[var(--warning-subtle)] border border-[var(--warning-border)] px-2 py-0.5 text-[12px] font-medium text-[var(--warning-text)]"
                                >
                                  {reviewCopy(reason)}
                                </span>
                              ))}
                            </div>
                          ) : null}

                          {/* Stored Evidence References (Separate from Suggested Fix) */}
                          {finding.evidenceRefs.length > 0 ? (
                            <div className="space-y-2 pt-1">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                                What we found
                              </p>
                              <div className="space-y-2">
                                {finding.evidenceRefs.map((ref) => (
                                  <div
                                    key={`${finding.id}_${ref.evidenceId}`}
                                    className="studio-surface flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
                                  >
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                                        <span className="font-semibold text-ink">
                                          {formatEvidenceSource(ref.source)}
                                        </span>
                                      </div>
                                      <p className="text-[13px] text-secondary">{ref.quote}</p>
                                    </div>

                                    {ref.startMs !== null ? (
                                      <button
                                        type="button"
                                        onClick={() => onJump(ref.startMs!)}
                                        className="inline-flex min-h-[44px] sm:min-h-[34px] items-center gap-1.5 rounded-lg border border-line-subtle bg-subtle px-3 py-1 text-[12px] font-medium text-accent-text hover:bg-accent-subtle transition-colors tabular-nums shrink-0"
                                      >
                                        <Play className="h-3 w-3" aria-hidden="true" />
                                        Jump to {formatDurationMs(ref.startMs)}
                                      </button>
                                    ) : (
                                      <span className="text-[12px] text-muted">
                                        File metadata
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : null}

                          {/* Saved Reviewer Override Banner */}
                          {finding.override ? (
                            <div className="rounded-lg border border-[var(--accent-border)] bg-accent-subtle px-3 py-2 text-[12px] text-ink space-y-0.5">
                              <p className="font-medium">
                                Reviewer override ({badge.label} · preserved original{' '}
                                {originalBadge.label})
                              </p>
                              <p className="text-secondary">
                                {finding.override.reason} ·{' '}
                                {formatShortDate(finding.override.overriddenAt)}
                              </p>
                            </div>
                          ) : null}
                            </div>
                          </details>

                          {isEditing ? (
                            <form
                              className="studio-subtle rounded-xl p-3.5 space-y-3"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSubmitOverride(finding.id);
                              }}
                            >
                              <div className="space-y-1">
                                <label
                                  htmlFor={`override-verdict-${finding.id}`}
                                  className="block text-[13px] font-medium text-ink"
                                >
                                  Reviewer verdict
                                </label>
                                <select
                                  id={`override-verdict-${finding.id}`}
                                  value={overrideVerdict}
                                  onChange={(e) =>
                                    setOverrideVerdict(e.target.value as FindingVerdict)
                                  }
                                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3 text-[14px]"
                                >
                                  <option value="satisfied">Satisfied</option>
                                  <option value="failed">Failed</option>
                                  <option value="uncertain">Uncertain</option>
                                  <option value="not_applicable">Not applicable</option>
                                </select>
                              </div>

                              <div className="space-y-1">
                                <label
                                  htmlFor={`override-reason-${finding.id}`}
                                  className="block text-[13px] font-medium text-ink"
                                >
                                  Override reason
                                </label>
                                <input
                                  id={`override-reason-${finding.id}`}
                                  type="text"
                                  required
                                  value={overrideReason}
                                  onChange={(e) => setOverrideReason(e.target.value)}
                                  placeholder="Explain why the reviewer verdict differs…"
                                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3.5 text-[14px]"
                                />
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  type="submit"
                                  variant="primary"
                                  size="sm"
                                  disabled={isSavingOverride || !overrideReason.trim()}
                                >
                                  {isSavingOverride ? 'Saving…' : 'Save override'}
                                </Button>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={isSavingOverride}
                                    onClick={() => setEditingFindingId(null)}
                                  >
                                    Cancel
                                  </Button>
                                </div>
                              </form>
                            ) : null}
                          </div>
                        </article>
                      );
                    })}
                    </div>
                  </section>
                ) : null}

                {wholeVideoFindings.length > 0 ? (
                  <section className="space-y-3 pt-1" aria-label="Whole video">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[12px] font-semibold uppercase tracking-wide text-muted">
                        Whole video
                      </h2>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 items-stretch">
                    {wholeVideoFindings.map((finding) => {
                      const badge = formatVerdictBadge(finding.effectiveVerdict);
                      const originalBadge = formatVerdictBadge(finding.verdict);
                      const isEditing = editingFindingId === finding.id;
                      const isSelected = selectedFindingId === finding.id;
                      const isQuietPassed = finding.effectiveVerdict === 'satisfied' && !isSelected;

                      return (
                        <article
                          key={finding.id}
                          data-finding-id={finding.id}
                          data-selected={isSelected ? 'true' : 'false'}
                          onClick={() => onSelectFinding?.(finding.id)}
                          className={`rounded-xl border p-3.5 min-h-[260px] flex flex-col justify-between gap-2.5 transition-colors cursor-pointer ${
                            isEditing ? 'sm:col-span-2 ' : ''
                          }${
                            isSelected
                              ? 'border-accent bg-accent-subtle shadow-[0_0_0_1px_var(--accent-border)]'
                              : isQuietPassed
                                ? 'border-line-subtle bg-subtle opacity-95'
                                : 'studio-surface hover:border-line-strong'
                          }`}
                        >
                          <div className="space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              {emailPicker(finding)}
                              <div className="flex flex-col items-end gap-1 ml-auto shrink-0">
                                <span
                                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-[11px] font-semibold ${badge.badgeClass}`}
                                >
                                  {finding.effectiveVerdict === 'satisfied' ? (
                                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                  ) : finding.effectiveVerdict === 'failed' ? (
                                    <XCircle className="h-3 w-3" aria-hidden="true" />
                                  ) : finding.effectiveVerdict === 'uncertain' ? (
                                    <HelpCircle className="h-3 w-3" aria-hidden="true" />
                                  ) : (
                                    <MinusCircle className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  {badge.label}
                                </span>
                                {finding.override ? (
                                  <span className="text-[11px] font-medium text-muted">
                                    Overridden from {originalBadge.label}
                                  </span>
                                ) : null}
                              </div>
                            </div>

                            <div className="space-y-1 break-words">
                              <h3 className="text-[14px] font-semibold leading-snug text-ink">
                                {finding.requirementLabel}
                              </h3>
                              <p className="text-[13px] leading-snug text-secondary">
                                {reviewCopy(finding.rationale)}
                              </p>
                            </div>
                          </div>

                          <div className="mt-auto space-y-2.5 pt-2.5 border-t border-line-subtle">
                            <div className="flex flex-wrap items-center gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenOverride(finding);
                              }}
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                              {isEditing
                                ? 'Cancel'
                                : finding.override
                                  ? 'Edit override'
                                  : 'Override verdict'}
                            </Button>
                            {finding.override ? (
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={isSavingOverride}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteOverride(finding);
                                }}
                                aria-label={`Delete override for ${finding.requirementLabel}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Delete
                              </Button>
                            ) : null}
                            </div>

                            <details
                              className="text-[12px] text-secondary"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <summary className="cursor-pointer select-none font-medium text-accent-text hover:underline">
                                Details
                              </summary>
                              <div className="mt-2 space-y-2.5 rounded-xl border border-line-subtle bg-subtle p-3">
                                <p className="text-[12px] text-secondary">
                                  <span className="font-semibold text-ink">Rule: </span>
                                  {finding.requirementRule}
                                </p>
                          {finding.suggestedFix &&
                          ['failed', 'uncertain'].includes(finding.effectiveVerdict) ? (
                            <div className="rounded-lg border border-[var(--accent-border)] bg-accent-subtle px-3 py-2 space-y-1">
                              <p className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-accent-text">
                                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                                How to improve
                              </p>
                              <p className="text-[13px] text-ink">
                                {reviewCopy(finding.suggestedFix)}
                              </p>
                            </div>
                          ) : null}

                          {finding.conflictNotice ? (
                            <div className="flex items-start gap-2 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-2 text-[13px] text-[var(--warning-text)]">
                              <AlertTriangle
                                className="h-4 w-4 shrink-0 mt-0.5"
                                aria-hidden="true"
                              />
                              <span>{reviewCopy(finding.conflictNotice)}</span>
                            </div>
                          ) : null}

                          {finding.uncertaintyReasons.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {finding.uncertaintyReasons.map((reason, idx) => (
                                <span
                                  key={`uw_${finding.id}_${idx}`}
                                  className="rounded-md bg-[var(--warning-subtle)] border border-[var(--warning-border)] px-2 py-0.5 text-[12px] font-medium text-[var(--warning-text)]"
                                >
                                  {reviewCopy(reason)}
                                </span>
                              ))}
                            </div>
                          ) : null}

                          {finding.evidenceRefs.length > 0 ? (
                            <div className="space-y-2 pt-1">
                              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                                What we found
                              </p>
                              <div className="space-y-2">
                                {finding.evidenceRefs.map((ref) => (
                                  <div
                                    key={`${finding.id}_${ref.evidenceId}`}
                                    className="studio-surface flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
                                  >
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                                        <span className="font-semibold text-ink">
                                          {formatEvidenceSource(ref.source)}
                                        </span>
                                      </div>
                                      <p className="text-[13px] text-secondary">{ref.quote}</p>
                                    </div>
                                    <span className="text-[12px] text-muted">
                                      File metadata
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : null}

                          {finding.override ? (
                            <div className="rounded-lg border border-[var(--accent-border)] bg-accent-subtle px-3 py-2 text-[12px] text-ink space-y-0.5">
                              <p className="font-medium">
                                Reviewer override ({badge.label} · preserved original{' '}
                                {originalBadge.label})
                              </p>
                              <p className="text-secondary">
                                {finding.override.reason} ·{' '}
                                {formatShortDate(finding.override.overriddenAt)}
                              </p>
                            </div>
                          ) : null}
                            </div>
                          </details>

                          {isEditing ? (
                            <form
                              onClick={(e) => e.stopPropagation()}
                              className="studio-subtle rounded-xl p-3.5 space-y-3"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleSubmitOverride(finding.id);
                              }}
                            >
                              <div className="space-y-1">
                                <label
                                  htmlFor={`override-verdict-${finding.id}`}
                                  className="block text-[13px] font-medium text-ink"
                                >
                                  Reviewer verdict
                                </label>
                                <select
                                  id={`override-verdict-${finding.id}`}
                                  value={overrideVerdict}
                                  onChange={(e) =>
                                    setOverrideVerdict(e.target.value as FindingVerdict)
                                  }
                                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3 text-[14px]"
                                >
                                  <option value="satisfied">Satisfied</option>
                                  <option value="failed">Failed</option>
                                  <option value="uncertain">Uncertain</option>
                                  <option value="not_applicable">Not applicable</option>
                                </select>
                              </div>

                              <div className="space-y-1">
                                <label
                                  htmlFor={`override-reason-${finding.id}`}
                                  className="block text-[13px] font-medium text-ink"
                                >
                                  Override reason
                                </label>
                                <input
                                  id={`override-reason-${finding.id}`}
                                  type="text"
                                  required
                                  value={overrideReason}
                                  onChange={(e) => setOverrideReason(e.target.value)}
                                  placeholder="Explain why the reviewer verdict differs…"
                                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3.5 text-[14px]"
                                />
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  type="submit"
                                  variant="primary"
                                  size="sm"
                                  disabled={isSavingOverride || !overrideReason.trim()}
                                >
                                  {isSavingOverride ? 'Saving…' : 'Save override'}
                                </Button>
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={isSavingOverride}
                                    onClick={() => setEditingFindingId(null)}
                                  >
                                    Cancel
                                  </Button>
                                </div>
                              </form>
                            ) : null}
                          </div>
                        </article>
                      );
                    })}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
