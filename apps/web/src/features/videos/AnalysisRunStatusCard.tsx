import { AnalysisProgress } from './AnalysisProgress';
import type {
  AnalysisRunDto,
  AnalysisRunEvidenceCounts,
  AnalysisStepState,
  AudioOutcome,
  JobDto,
} from '@retake/contracts';
import { AlertTriangle, CheckCircle2, Clock, Film, Mic, RefreshCw, XCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { apiClient, createIdempotencyKey } from '@/lib/api-client';

interface AnalysisRunStatusCardProps {
  initialRun: AnalysisRunDto;
  initialJobs?: JobDto[] | undefined;
  initialCounts?: AnalysisRunEvidenceCounts | undefined;
  reviewHref?: string | undefined;
  onRunUpdated?: (run: AnalysisRunDto) => void;
  onOpenReview?: (run: AnalysisRunDto) => void;
  onReadyAutoContinue?: (run: AnalysisRunDto) => void;
}

function getStepBadge(state: AnalysisStepState): {
  label: string;
  badgeClass: string;
} {
  switch (state) {
    case 'succeeded':
      return {
        label: 'Complete',
        badgeClass: 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]',
      };
    case 'skipped':
      return {
        label: 'Skipped',
        badgeClass: 'bg-subtle text-secondary border-line-subtle',
      };
    case 'running':
      return {
        label: 'Running',
        badgeClass: 'bg-accent-subtle text-accent-text border-[var(--accent-border)]',
      };
    case 'failed':
      return {
        label: 'Failed',
        badgeClass: 'bg-[var(--danger-subtle)] text-[var(--danger-text)] border-[var(--danger-border)]',
      };
    case 'cancelled':
      return {
        label: 'Cancelled',
        badgeClass: 'bg-subtle text-secondary border-line-subtle',
      };
    case 'pending':
    default:
      return {
        label: 'Queued',
        badgeClass: 'bg-subtle text-secondary border-line-subtle',
      };
  }
}

function formatAudioOutcomeLabel(outcome: AudioOutcome | undefined): string | null {
  switch (outcome) {
    case 'transcribed':
      return 'Transcribed';
    case 'silent_audio':
      return 'Silent audio';
    case 'no_audio':
      return 'No audio track';
    case 'failed':
      return 'Audio failed';
    case 'cancelled':
      return 'Cancelled';
    case 'pending':
    default:
      return null;
  }
}

export function AnalysisRunStatusCard({
  initialRun,
  initialJobs,
  initialCounts,
  reviewHref,
  onRunUpdated,
  onOpenReview,
  onReadyAutoContinue,
}: AnalysisRunStatusCardProps) {
  const [run, setRun] = useState<AnalysisRunDto>(initialRun);
  const [jobs, setJobs] = useState<JobDto[]>(initialJobs ?? []);
  const [counts, setCounts] = useState<AnalysisRunEvidenceCounts>(
    initialCounts ?? { observations: 0, transcriptSegments: 0 },
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [isMutating, setIsMutating] = useState(false);
  const onRunUpdatedRef = useRef(onRunUpdated);
  onRunUpdatedRef.current = onRunUpdated;
  const onReadyAutoContinueRef = useRef(onReadyAutoContinue);
  onReadyAutoContinueRef.current = onReadyAutoContinue;
  const wasNonReadyOnMountRef = useRef(initialRun.state !== 'ready');
  const autoContinuedRunIdRef = useRef<string | null>(null);

  useEffect(() => {
    setRun(initialRun);
    if (initialRun.state !== 'ready') {
      wasNonReadyOnMountRef.current = true;
    }
    if (initialJobs) {
      setJobs(initialJobs);
    }
    if (initialCounts) {
      setCounts(initialCounts);
    }
  }, [initialRun, initialJobs, initialCounts]);

  const isTerminal =
    run.state === 'ready' ||
    run.state === 'partial' ||
    run.state === 'failed' ||
    run.state === 'cancelled';

  const hasBranchJobs = jobs.length > 0;

  useEffect(() => {
    // Poll while active, or fetch once on mount if reloading a completed run without hydrated jobs.
    if (isTerminal && hasBranchJobs) {
      return;
    }

    let cancelled = false;
    let timerId: number | undefined;
    let consecutiveErrors = 0;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(() => void pollOnce(), delayMs);
    };

    const pollOnce = async () => {
      if (cancelled) return;
      try {
        const res = await apiClient.getAnalysisRun(run.id);
        if (cancelled) return;
        consecutiveErrors = 0;
        setRun(res.run);
        if (res.jobs) setJobs(res.jobs);
        if (res.evidenceCounts) setCounts(res.evidenceCounts);
        onRunUpdatedRef.current?.(res.run);

        const terminal =
          res.run.state === 'ready' ||
          res.run.state === 'partial' ||
          res.run.state === 'failed' ||
          res.run.state === 'cancelled';
        if (
          res.run.state === 'ready' &&
          wasNonReadyOnMountRef.current &&
          autoContinuedRunIdRef.current !== res.run.id
        ) {
          autoContinuedRunIdRef.current = res.run.id;
          onReadyAutoContinueRef.current?.(res.run);
        }
        if (terminal) {
          return;
        }

        scheduleNext(document.visibilityState === 'visible' ? 2000 : 6000);
      } catch {
        if (cancelled) return;
        consecutiveErrors += 1;
        if (!isTerminal) {
          scheduleNext(Math.min(6000, 2000 * consecutiveErrors));
        }
      }
    };

    if (isTerminal && !hasBranchJobs) {
      scheduleNext(0);
    } else {
      scheduleNext(document.visibilityState === 'visible' ? 2000 : 6000);
    }

    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [run.id, run.state, isTerminal, hasBranchJobs]);

  const handleRetryFailed = async () => {
    setActionError(null);
    setIsMutating(true);
    try {
      const res = await apiClient.retryAnalysisRun(run.id, createIdempotencyKey());
      setRun(res.run);
      if (res.jobs) setJobs(res.jobs);
      if (res.evidenceCounts) setCounts(res.evidenceCounts);
      onRunUpdated?.(res.run);
      if (
        res.run.state === 'ready' &&
        wasNonReadyOnMountRef.current &&
        autoContinuedRunIdRef.current !== res.run.id
      ) {
        autoContinuedRunIdRef.current = res.run.id;
        onReadyAutoContinueRef.current?.(res.run);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not retry failed analysis step.');
    } finally {
      setIsMutating(false);
    }
  };

  const handleCancelRun = async () => {
    setActionError(null);
    setIsMutating(true);
    try {
      const res = await apiClient.cancelAnalysisRun(run.id);
      setRun(res.run);
      if (res.jobs) setJobs(res.jobs);
      if (res.evidenceCounts) setCounts(res.evidenceCounts);
      onRunUpdated?.(res.run);
      if (
        res.run.state === 'ready' &&
        wasNonReadyOnMountRef.current &&
        autoContinuedRunIdRef.current !== res.run.id
      ) {
        autoContinuedRunIdRef.current = res.run.id;
        onReadyAutoContinueRef.current?.(res.run);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not cancel analysis run.');
    } finally {
      setIsMutating(false);
    }
  };

  const handleProceedPartial = async () => {
    setActionError(null);
    setIsMutating(true);
    try {
      const res = await apiClient.proceedPartialAnalysisRun(run.id);
      setRun(res.run);
      if (res.jobs) setJobs(res.jobs);
      if (res.evidenceCounts) setCounts(res.evidenceCounts);
      onRunUpdated?.(res.run);
      if (
        res.run.state === 'ready' &&
        wasNonReadyOnMountRef.current &&
        autoContinuedRunIdRef.current !== res.run.id
      ) {
        autoContinuedRunIdRef.current = res.run.id;
        onReadyAutoContinueRef.current?.(res.run);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not proceed with partial evidence.',
      );
    } finally {
      setIsMutating(false);
    }
  };

  if (!isTerminal)
    return (
      <AnalysisProgress>
        {actionError && (
          <Alert tone="error" title="Could not cancel analysis">
            {actionError}
          </Alert>
        )}
        <Button variant="secondary" disabled={isMutating} onClick={() => void handleCancelRun()}>
          Cancel run
        </Button>
      </AnalysisProgress>
    );
  const videoBadge = getStepBadge(run.stepStates.videoUnderstanding);
  const audioBadge = getStepBadge(run.stepStates.audioTranscription);
  const audioOutcomeText = formatAudioOutcomeLabel(run.audioOutcome);

  const headerToneClass =
    run.state === 'ready'
      ? 'border-[var(--success-border)] bg-[var(--success-subtle)]'
      : run.state === 'partial'
        ? 'border-[var(--warning-border)] bg-[var(--warning-subtle)]'
        : run.state === 'failed'
          ? 'border-[var(--danger-border)] bg-[var(--danger-subtle)]'
          : 'border-line-subtle bg-surface';

  return (
    <section
      aria-label="Analysis run status"
      className={`rounded-[14px] border p-5 space-y-4 shadow-[var(--shadow-card)] ${headerToneClass}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-[15px] font-semibold text-ink">
            {run.state === 'ready' ? (
              <CheckCircle2 className="h-5 w-5 text-[var(--success-text)] shrink-0" aria-hidden="true" />
            ) : run.state === 'partial' ? (
              <AlertTriangle className="h-5 w-5 text-[var(--warning-text)] shrink-0" aria-hidden="true" />
            ) : run.state === 'failed' || run.state === 'cancelled' ? (
              <XCircle className="h-5 w-5 text-[var(--danger-text)] shrink-0" aria-hidden="true" />
            ) : (
              <Clock className="h-5 w-5 text-accent-text shrink-0" aria-hidden="true" />
            )}
            <span>Analysis run created ({run.state})</span>
          </div>
          <p className="text-[12px] text-secondary tabular-nums">
            Run <span className="font-mono text-[11px] text-ink">{run.id}</span> · Cut v
            {run.videoVersion} · Brief rev {run.briefRevision} ({run.confirmedRequirementCount}{' '}
            confirmed {run.confirmedRequirementCount === 1 ? 'requirement' : 'requirements'})
          </p>
        </div>
      </div>

      {actionError ? (
        <Alert tone="error" title="Could not update run">
          <p>{actionError}</p>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-3">
        <div
          data-testid="step-row-video"
          className="studio-surface rounded-xl px-4 py-3 flex flex-wrap items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <Film className="h-4 w-4 text-accent-text mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-medium text-ink">Video understanding</span>
              </div>
              <p className="text-[13px] text-secondary">
                {run.stepStates.videoUnderstanding === 'succeeded'
                  ? `Captured ${counts.observations} visual and on-screen observation${counts.observations === 1 ? '' : 's'}`
                  : 'No visual results available'}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-[12px] font-medium shrink-0 ${videoBadge.badgeClass}`}
          >
            {videoBadge.label}
          </span>
        </div>

        <div
          data-testid="step-row-audio"
          className="studio-surface rounded-xl px-4 py-3 flex flex-wrap items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <Mic className="h-4 w-4 text-accent-text mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-medium text-ink">Speech transcription</span>

                {audioOutcomeText ? (
                  <span className="rounded-md border border-line-subtle bg-subtle px-2 py-0.5 text-[11px] font-medium text-ink">
                    {audioOutcomeText}
                    {run.audioLanguage ? ` · ${run.audioLanguage}` : ''}
                  </span>
                ) : null}
              </div>
              <p className="text-[13px] text-secondary">
                {run.audioOutcome === 'no_audio'
                  ? 'No audio track in video'
                  : run.audioOutcome === 'silent_audio'
                    ? 'Silent audio track (no speech detected)'
                    : run.stepStates.audioTranscription === 'succeeded'
                      ? `Transcribed ${counts.transcriptSegments} speech segment${counts.transcriptSegments === 1 ? '' : 's'}`
                      : 'No transcript available'}
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center rounded-md border px-2.5 py-0.5 text-[12px] font-medium shrink-0 ${audioBadge.badgeClass}`}
          >
            {audioBadge.label}
          </span>
        </div>
      </div>

      {run.state === 'partial' || run.state === 'failed' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-[13px] text-secondary">
            {run.state === 'partial'
              ? 'Successful evidence was preserved. Retry only the failed step or continue with affected checks flagged uncertain.'
              : 'Analysis stopped because both steps failed.'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              disabled={isMutating}
              onClick={() => void handleRetryFailed()}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Retry failed step
            </Button>
            {run.state === 'partial' ? (
              <Button
                variant="secondary"
                disabled={isMutating}
                onClick={() => void handleProceedPartial()}
              >
                Proceed with uncertain checks
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {run.state === 'ready' ? (
        <div className="studio-surface rounded-xl px-4 py-3 space-y-2 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-ink">Video analysis complete</span>
            <span className="text-secondary tabular-nums">
              {counts.observations} observation{counts.observations === 1 ? '' : 's'} ·{' '}
              {counts.transcriptSegments} transcript segment
              {counts.transcriptSegments === 1 ? '' : 's'}
            </span>
          </div>

          {run.uncertainChecksFlagged ? (
            <p className="text-[var(--warning-text)] font-medium">
              Proceeding with partial evidence — checks relying on the incomplete branch will be
              marked uncertain.
            </p>
          ) : null}
          {reviewHref ? (
            <div className="pt-1">
              <a
                href={reviewHref}
                onClick={(event) => {
                  if (onOpenReview) {
                    event.preventDefault();
                    onOpenReview(run);
                  }
                }}
                className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] bg-accent px-4 py-2 text-[14px] font-medium text-[var(--accent-foreground)] hover:bg-accent-hover transition-colors"
              >
                View assessment
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
