import { reviewCopy } from '@/lib/review-copy';
import { AnalysisProgress } from '../videos/AnalysisProgress';
import { useRef } from 'react';
import { Notes, useNotes } from './Notes';
import type {
  AnalysisRunDto,
  EvidenceSourceFilter,
  EvidenceTab,
  ObservationDto,
  OverrideFindingResponse,
  ResolveSpeechConflictInput,
  RunReviewMarkerDto,
  RunReviewMarkerGroupDto,
  SpeechConflictDto,
  TranscriptSegmentDto,
  VideoVersionDto,
} from '@retake/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  FileText,
  Mic,
  Play,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { StepProgress } from '@/components/ui/StepProgress';
import {
  AssessmentFindingsPanel,
  type FindingsFilter,
} from '@/features/review/AssessmentFindingsPanel';
import { ReviewVideoPlayer } from '@/features/review/ReviewVideoPlayer';
import type { VideoSeekRequest } from '@/features/videos/VideoPlayerPreview';
import { apiClient, createIdempotencyKey } from '@/lib/api-client';
import { formatDurationMs, formatShortDate } from '@/lib/format';
import { computeTimelinePercent, findActiveMarkersAtTime } from '@/lib/timeline';

type UiTab = Exclude<EvidenceTab, 'all'> | 'assessment';

const TAB_ITEMS: Array<{ id: UiTab; label: string }> = [
  { id: 'overview', label: 'Overview' },

  { id: 'visuals', label: 'Visuals' },
  { id: 'speech', label: 'Speech' },
  { id: 'conflicts', label: 'Conflicts' },
];

const SOURCE_OPTIONS_BY_TAB: Record<UiTab, Array<{ id: EvidenceSourceFilter; label: string }>> = {
  overview: [
    { id: 'all', label: 'All sources' },
    { id: 'gemini_visual', label: 'Video images' },
    { id: 'gemini_ocr', label: 'On-screen text' },
    { id: 'gemini_audio', label: 'Spoken audio' },
    { id: 'whisper', label: 'Transcript' },
    { id: 'ffprobe', label: 'File details' },
  ],
  visuals: [
    { id: 'all', label: 'All visuals' },
    { id: 'gemini_visual', label: 'Video images' },
    { id: 'gemini_ocr', label: 'On-screen text' },
  ],
  speech: [
    { id: 'all', label: 'All speech' },
    { id: 'gemini_audio', label: 'Spoken audio' },
    { id: 'whisper', label: 'Transcript' },
  ],
  conflicts: [],
  assessment: [],
};

function formatSourceLabel(source: ObservationDto['source'] | TranscriptSegmentDto['source']): {
  label: string;
  badgeClass: string;
} {
  switch (source) {
    case 'gemini_visual':
      return {
        label: 'Visuals',
        badgeClass: 'bg-accent-subtle text-accent-text border-[var(--accent-border)]',
      };
    case 'gemini_ocr':
      return {
        label: 'On-screen text',
        badgeClass: 'bg-subtle text-ink border-line-strong',
      };
    case 'gemini_audio':
      return {
        label: 'Spoken audio',
        badgeClass: 'bg-accent-subtle text-accent-text border-[var(--accent-border)]',
      };
    case 'whisper':
      return {
        label: 'Transcript',
        badgeClass: 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]',
      };
    case 'ffprobe':
    default:
      return {
        label: 'File details',
        badgeClass: 'bg-subtle text-secondary border-line-subtle',
      };
  }
}

function formatConflictKind(kind: SpeechConflictDto['kind']): string {
  switch (kind) {
    case 'code_or_number_mismatch':
      return 'Code or number mismatch';
    case 'transcript_mismatch':
    default:
      return 'Transcript mismatch';
  }
}

function formatConflictStatus(conflict: SpeechConflictDto): {
  label: string;
  badgeClass: string;
} {
  switch (conflict.resolutionChoice) {
    case 'keep_gemini':
      return {
        label: 'Kept audio',
        badgeClass: 'bg-accent-subtle text-accent-text border-[var(--accent-border)]',
      };
    case 'keep_whisper':
      return {
        label: 'Kept Transcript',
        badgeClass: 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]',
      };
    case 'custom':
      return {
        label: 'Custom resolution',
        badgeClass: 'bg-accent-subtle text-accent-text border-[var(--accent-border)]',
      };
    case 'both_uncertain':
      return {
        label: 'Both uncertain',
        badgeClass: 'bg-[var(--warning-subtle)] text-[var(--warning-text)] border-[var(--warning-border)]',
      };
    default:
      return {
        label: 'Unresolved',
        badgeClass: 'bg-[var(--danger-subtle)] text-[var(--danger-text)] border-[var(--danger-border)]',
      };
  }
}

function formatAudioOutcomeText(outcome: AnalysisRunDto['audioOutcome']): string {
  switch (outcome) {
    case 'transcribed':
      return 'Transcribed';
    case 'silent_audio':
      return 'Silent audio track';
    case 'no_audio':
      return 'No audio track';
    case 'failed':
      return 'Audio failed';
    case 'cancelled':
      return 'Cancelled';
    case 'pending':
    default:
      return 'Pending';
  }
}

type TimelineEntry =
  | {
      key: string;
      kind: 'observation';
      startMs: number | null;
      sortOrder: number;
      observation: ObservationDto;
    }
  | {
      key: string;
      kind: 'transcript';
      startMs: number;
      sortOrder: number;
      segment: TranscriptSegmentDto;
    };

function mergeById<T extends { id: string }>(first: T[], rest: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of [...first, ...rest]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function RunResultsPage() {
  const {
    id: campaignId = '',
    videoId: routeVideoId,
    runId: routeRunId,
  } = useParams<{
    id: string;
    videoId?: string;
    runId?: string;
  }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const requestedRunId = routeRunId ?? searchParams.get('runId') ?? undefined;

  const parseInitialTab = (): UiTab => {
    const t = searchParams.get('tab');
    if (
      t === 'overview' ||
      t === 'assessment' ||
      t === 'visuals' ||
      t === 'speech' ||
      t === 'conflicts'
    ) {
      return t;
    }
    return 'assessment';
  };

  const parseInitialFilter = (): FindingsFilter => {
    const f = searchParams.get('filter');
    if (
      f === 'all' ||
      f === 'needs_attention' ||
      f === 'passed' ||
      f === 'manual' ||
      f === 'not_applicable'
    ) {
      return f;
    }
    return 'all';
  };

  const [activeTab, setActiveTab] = useState<UiTab>(parseInitialTab);
  const draftFromFindings = useRef<((ids: string[]) => void) | null>(null);
  const openNewNoteRef = useRef<(() => void) | null>(null);
  const assessmentDialogRef = useRef<HTMLDialogElement>(null);
  const [assessmentModalOpen, setAssessmentModalOpen] = useState(false);

  const openAssessmentModal = () => {
    setAssessmentModalOpen(true);
    const el = assessmentDialogRef.current;
    if (el && !el.open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    }
  };

  const closeAssessmentModal = () => {
    const el = assessmentDialogRef.current;
    if (el?.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
    }
    setAssessmentModalOpen(false);
  };
  const [findingsFilter, setFindingsFilter] = useState<FindingsFilter>(parseInitialFilter);
  const [selectedFindingId, setSelectedFindingId] = useState<string | null>(
    searchParams.get('finding'),
  );
  const [activeTimeMs, setActiveTimeMs] = useState<number>(0);
  const [sourceFilter, setSourceFilter] = useState<EvidenceSourceFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [seekRequest, setSeekRequest] = useState<VideoSeekRequest | undefined>(undefined);

  const updateUrlState = (patch: {
    tab?: UiTab;
    filter?: FindingsFilter;
    finding?: string | null;
  }) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (patch.tab !== undefined) next.set('tab', patch.tab);
        if (patch.filter !== undefined) next.set('filter', patch.filter);
        if (patch.finding !== undefined) {
          if (patch.finding) next.set('finding', patch.finding);
          else next.delete('finding');
        }
        return next;
      },
      { replace: true },
    );
  };

  const [extraObservations, setExtraObservations] = useState<ObservationDto[]>([]);
  const [extraSegments, setExtraSegments] = useState<TranscriptSegmentDto[]>([]);
  const [extraConflicts, setExtraConflicts] = useState<SpeechConflictDto[]>([]);
  const [pagedNextCursor, setPagedNextCursor] = useState<string | null | undefined>(undefined);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const [resolvedOverrides, setResolvedOverrides] = useState<Record<string, SpeechConflictDto>>({});
  const [customEditorConflictId, setCustomEditorConflictId] = useState<string | null>(null);
  const [customTextDraft, setCustomTextDraft] = useState('');
  const [customNoteDraft, setCustomNoteDraft] = useState('');
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [isTriggeringAssessment, setIsTriggeringAssessment] = useState(false);

  const campaignQuery = useQuery({
    queryKey: ['campaign', campaignId],
    queryFn: () => apiClient.getCampaign(campaignId),
    enabled: Boolean(campaignId),
  });

  const videosQuery = useQuery({
    queryKey: ['campaign-videos', campaignId],
    queryFn: () => apiClient.listCampaignVideos(campaignId),
    enabled: Boolean(campaignId),
  });

  const runsQuery = useQuery({
    queryKey: ['campaign-runs', campaignId],
    queryFn: () => apiClient.listCampaignRuns(campaignId),
    enabled: Boolean(campaignId),
  });

  const runs = useMemo(() => runsQuery.data?.items ?? [], [runsQuery.data?.items]);
  const videos = useMemo(() => videosQuery.data?.items ?? [], [videosQuery.data?.items]);

  const activeRun: AnalysisRunDto | null = useMemo(() => {
    if (requestedRunId) {
      return runs.find((r) => r.id === requestedRunId) ?? null;
    }
    if (routeVideoId) {
      return (
        runs.find((r) => r.videoId === routeVideoId && r.state === 'ready') ??
        runs.find((r) => r.videoId === routeVideoId) ??
        null
      );
    }
    return runs[0] ?? null;
  }, [requestedRunId, routeVideoId, runs]);

  const activeVideo: VideoVersionDto | null = useMemo(() => {
    const vid = activeRun?.videoId ?? routeVideoId;
    if (!vid) return null;
    return videos.find((v) => v.id === vid) ?? null;
  }, [activeRun?.videoId, routeVideoId, videos]);

  const evidenceQueryTab: Exclude<EvidenceTab, 'all'> =
    activeTab === 'assessment' ? 'overview' : activeTab;

  const trimmedQuery = searchInput.trim();
  const effectiveSourceFilter: EvidenceSourceFilter =
    activeTab === 'conflicts' || activeTab === 'assessment' ? 'all' : sourceFilter;

  useEffect(() => {
    setExtraObservations([]);
    setExtraSegments([]);
    setExtraConflicts([]);
    setPagedNextCursor(undefined);
    setLoadMoreError(null);
  }, [activeRun?.id, evidenceQueryTab, effectiveSourceFilter, trimmedQuery]);

  const evidenceQuery = useQuery({
    queryKey: [
      'run-evidence',
      activeRun?.id ?? '',
      evidenceQueryTab,
      effectiveSourceFilter,
      trimmedQuery,
    ],
    queryFn: () =>
      apiClient.getRunEvidence(activeRun!.id, {
        tab: evidenceQueryTab,
        source: effectiveSourceFilter,
        ...(trimmedQuery ? { q: trimmedQuery } : {}),
        limit: 50,
      }),
    enabled: Boolean(activeRun?.id),
  });

  const findingsQuery = useQuery({
    queryKey: ['run-findings', activeRun?.id ?? ''],
    queryFn: () => apiClient.getRunFindings(activeRun!.id),
    enabled: Boolean(activeRun?.id),
    refetchInterval: (query) => {
      const state = query.state.data?.run.stepStates.assessment ?? activeRun?.stepStates.assessment;
      if (activeRun?.state === 'ready' && (state === 'running' || state === 'pending')) {
        return 2000;
      }
      return false;
    },
  });

  const runData = findingsQuery.data?.run ?? evidenceQuery.data?.run ?? activeRun;
  const summary = evidenceQuery.data?.summary;
  const noteData = useNotes(activeVideo?.id ?? '', runData?.id ?? '', findingsQuery.data?.findings);
  const findingsSummary = findingsQuery.data?.summary;

  const observations = useMemo(
    () => mergeById(evidenceQuery.data?.observations ?? [], extraObservations),
    [evidenceQuery.data?.observations, extraObservations],
  );

  const transcriptSegments = useMemo(
    () => mergeById(evidenceQuery.data?.transcriptSegments ?? [], extraSegments),
    [evidenceQuery.data?.transcriptSegments, extraSegments],
  );

  const conflicts = useMemo(
    () =>
      mergeById(evidenceQuery.data?.conflicts ?? [], extraConflicts).map(
        (cnf) => resolvedOverrides[cnf.id] ?? cnf,
      ),
    [evidenceQuery.data?.conflicts, extraConflicts, resolvedOverrides],
  );

  const nextCursor =
    pagedNextCursor !== undefined ? pagedNextCursor : (evidenceQuery.data?.nextCursor ?? null);

  const overviewTimeline: TimelineEntry[] = useMemo(() => {
    const entries: TimelineEntry[] = [
      ...observations.map((observation) => ({
        key: `obs_${observation.id}`,
        kind: 'observation' as const,
        startMs: observation.startMs,
        sortOrder: observation.startMs ?? Number.MAX_SAFE_INTEGER,
        observation,
      })),
      ...transcriptSegments.map((segment) => ({
        key: `seg_${segment.id}`,
        kind: 'transcript' as const,
        startMs: segment.startMs,
        sortOrder: segment.startMs,
        segment,
      })),
    ];
    entries.sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key));
    return entries;
  }, [observations, transcriptSegments]);

  const [moreOpen, setMoreOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const handleTabChange = (nextTab: UiTab) => {
    setMoreOpen(false);
    setActiveTab(nextTab);
    updateUrlState({ tab: nextTab });
    const validSources = SOURCE_OPTIONS_BY_TAB[nextTab].map((s) => s.id);
    if (!validSources.includes(sourceFilter)) {
      setSourceFilter('all');
    }
  };

  const handleFindingsFilterChange = (nextFilter: FindingsFilter) => {
    setFindingsFilter(nextFilter);
    updateUrlState({ filter: nextFilter });
  };

  const handleSelectFinding = (findingId: string) => {
    setSelectedFindingId(findingId);
    updateUrlState({ finding: findingId });
  };

  const handleSelectMarker = (marker: RunReviewMarkerDto) => {
    setSelectedFindingId(marker.findingId);
    setActiveTab('assessment');
    updateUrlState({ tab: 'assessment', finding: marker.findingId });
  };

  const handleJumpToTime = (timeMs: number) => {
    setSeekRequest((prev) => ({
      timeMs: Math.max(0, timeMs),
      seq: (prev?.seq ?? 0) + 1,
    }));
  };

  const { timelineMarkers, timelineMarkerGroups } = useMemo(() => {
    const durationMs = activeVideo?.metadata?.durationMs ?? 0;
    const allFindings = findingsQuery.data?.findings ?? [];
    if (durationMs <= 0 || allFindings.length === 0) {
      return {
        timelineMarkers: [] as RunReviewMarkerDto[],
        timelineMarkerGroups: [] as RunReviewMarkerGroupDto[],
      };
    }

    const rank = (v: RunReviewMarkerDto['verdict']) =>
      v === 'failed' ? 3 : v === 'uncertain' ? 2 : v === 'satisfied' ? 1 : 0;

    const markers: RunReviewMarkerDto[] = [];
    for (const f of allFindings) {
      const timed = f.evidenceRefs.filter(
        (ref) => ref.startMs !== null && Number.isFinite(ref.startMs) && ref.startMs >= 0,
      );
      timed.forEach((ref, idx) => {
        const startMs = Math.max(0, ref.startMs as number);
        const endMs =
          ref.endMs !== null && Number.isFinite(ref.endMs) && ref.endMs >= startMs
            ? ref.endMs
            : startMs;
        const pos = computeTimelinePercent(startMs, durationMs);
        if (pos === null) return;
        markers.push({
          id: `mkr_${f.id}_${ref.evidenceId}_${idx}`,
          findingId: f.id,
          requirementId: f.requirementId,
          requirementLabel: f.requirementLabel,
          requirementPriority: f.requirementPriority,
          evidenceId: ref.evidenceId,
          source: ref.source,
          startMs,
          endMs,
          positionPercent: pos,
          verdict: f.effectiveVerdict,
        });
      });
    }

    markers.sort(
      (a, b) =>
        a.startMs - b.startMs || rank(b.verdict) - rank(a.verdict) || a.id.localeCompare(b.id),
    );

    const groups: RunReviewMarkerGroupDto[] = [];
    for (const m of markers) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(m.positionPercent - last.positionPercent) <= 2.5) {
        last.markers.push(m);
        last.markerCount = last.markers.length;
        last.endMs = Math.max(last.endMs, m.endMs);
        if (!last.findingIds.includes(m.findingId)) last.findingIds.push(m.findingId);
        if (rank(m.verdict) > rank(last.highestVerdict)) last.highestVerdict = m.verdict;
      } else {
        groups.push({
          id: `grp_${m.id}`,
          positionPercent: m.positionPercent,
          startMs: m.startMs,
          endMs: m.endMs,
          highestVerdict: m.verdict,
          markerCount: 1,
          findingIds: [m.findingId],
          markers: [m],
        });
      }
    }

    return { timelineMarkers: markers, timelineMarkerGroups: groups };
  }, [activeVideo?.metadata?.durationMs, findingsQuery.data?.findings]);

  const activeFindingIds = useMemo(() => {
    const active = findActiveMarkersAtTime(timelineMarkers, activeTimeMs);
    return Array.from(new Set(active.map((m) => m.findingId)));
  }, [timelineMarkers, activeTimeMs]);

  const handleLoadMore = async () => {
    if (!activeRun || !nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const page = await apiClient.getRunEvidence(activeRun.id, {
        tab: evidenceQueryTab,
        source: effectiveSourceFilter,
        ...(trimmedQuery ? { q: trimmedQuery } : {}),
        cursor: nextCursor,
        limit: 50,
      });
      setExtraObservations((prev) => [...prev, ...page.observations]);
      setExtraSegments((prev) => [...prev, ...page.transcriptSegments]);
      setExtraConflicts((prev) => [...prev, ...page.conflicts]);
      setPagedNextCursor(page.nextCursor);
    } catch (err) {
      setLoadMoreError(err instanceof Error ? err.message : 'Could not load more evidence.');
    } finally {
      setIsLoadingMore(false);
    }
  };

  const submitConflictResolution = async (
    conflictId: string,
    payload: ResolveSpeechConflictInput,
  ) => {
    if (!activeRun) return;
    setResolvingConflictId(conflictId);
    setResolveError(null);
    try {
      const res = await apiClient.resolveSpeechConflict(
        activeRun.id,
        conflictId,
        payload,
        createIdempotencyKey(),
      );
      setResolvedOverrides((prev) => ({
        ...prev,
        [conflictId]: res.conflict,
      }));
      if (customEditorConflictId === conflictId) {
        setCustomEditorConflictId(null);
        setCustomTextDraft('');
        setCustomNoteDraft('');
      }
      await queryClient.invalidateQueries({ queryKey: ['run-evidence', activeRun.id] });
      await queryClient.invalidateQueries({ queryKey: ['campaign-runs', campaignId] });
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : 'Could not save conflict resolution.');
    } finally {
      setResolvingConflictId(null);
    }
  };

  const handleTriggerAssessment = async () => {
    if (!activeRun || isTriggeringAssessment) return;
    setIsTriggeringAssessment(true);
    try {
      await apiClient.triggerRunAssessment(activeRun.id, createIdempotencyKey());
      await queryClient.invalidateQueries({ queryKey: ['run-findings', activeRun.id] });
      await queryClient.invalidateQueries({ queryKey: ['campaign-runs', campaignId] });
    } finally {
      setIsTriggeringAssessment(false);
    }
  };

  const handleOverrideSaved = async (_result: OverrideFindingResponse) => {
    if (!activeRun) return;
    await queryClient.invalidateQueries({ queryKey: ['run-findings', activeRun.id] });
    await queryClient.invalidateQueries({ queryKey: ['campaign-runs', campaignId] });
  };

  const matching = runData?.stepStates.assessment;
  if (
    activeTab === 'assessment' &&
    !findingsQuery.isError &&
    (campaignQuery.isLoading ||
      videosQuery.isLoading ||
      runsQuery.isLoading ||
      findingsQuery.isLoading ||
      (runData?.state === 'ready' && (matching === 'running' || matching === 'pending')))
  )
    return (
      <AnalysisProgress matching>
        {matching === 'pending' && !findingsQuery.isLoading && (
          <Button disabled={isTriggeringAssessment} onClick={() => void handleTriggerAssessment()}>
            Run assessment
          </Button>
        )}
      </AnalysisProgress>
    );
  if (campaignQuery.isLoading || runsQuery.isLoading || videosQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-6 w-44 rounded-lg bg-surface border border-line-subtle animate-pulse" />
        <div className="h-64 rounded-[14px] bg-surface border border-line-subtle animate-pulse" />
      </div>
    );
  }

  if (campaignQuery.isError) {
    return (
      <Alert tone="error" title="Could not load review results">
        <p>
          {campaignQuery.error instanceof Error
            ? campaignQuery.error.message
            : 'Campaign was not found.'}
        </p>
      </Alert>
    );
  }

  const campaign = campaignQuery.data?.campaign;

  if (!runData || !activeVideo) {
    return (
      <div className="space-y-6">
        <Link
          to={`/campaigns/${campaignId}/video`}
          className="inline-flex min-h-[44px] items-center gap-1.5 text-[14px] font-medium text-secondary hover:text-ink transition-colors"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to video upload
        </Link>

        <Alert tone="error" title="No completed analysis run found">
          <p>
            Start an analysis run on the creator video cut before opening the results and transcript
            explorer.
          </p>
        </Alert>
      </div>
    );
  }

  const incompleteWarnings =
    summary?.incompleteEvidenceWarnings ?? runData.incompleteEvidenceWarnings ?? [];
  const coverageLimitations = summary?.coverageLimitations ?? runData.coverageLimitations ?? [];
  const undetectedCues = summary?.undetectedCues ?? runData.undetectedCues ?? [];
  const hasPartialBranch =
    runData.state === 'partial' ||
    runData.uncertainChecksFlagged ||
    runData.stepStates.videoUnderstanding === 'failed' ||
    runData.stepStates.audioTranscription === 'failed';
  const hasNotices =
    hasPartialBranch ||
    incompleteWarnings.length > 0 ||
    coverageLimitations.length > 0 ||
    undetectedCues.length > 0;

  const displayUnresolvedCount =
    summary !== undefined && Object.keys(resolvedOverrides).length === 0
      ? summary.unresolvedConflictCount
      : conflicts.filter((c) => c.status === 'unresolved').length;

  const sourceOptions = SOURCE_OPTIONS_BY_TAB[activeTab];

  return (
    <div className="w-full space-y-4">
      <div>
        <Link
          to={`/campaigns/${campaignId}/video`}
          className="inline-flex min-h-[40px] items-center gap-1.5 text-[14px] font-medium text-secondary hover:text-ink transition-colors rounded-lg px-2 -ml-2"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back to video &amp; run status
        </Link>

        <div className="mt-1">
          <StepProgress
            current="Review"
            campaignId={campaignId}
            briefId={runData.briefId}
            canAccessRequirements={true}
            isRequirementsConfirmed={true}
          />
        </div>

        <div className="mt-2.5 flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-ink">
              {activeTab === 'assessment' ? 'Video assessment' : 'Evidence & transcript explorer'}
            </h1>
            <p className="text-[14px] text-secondary">
              {campaign
                ? `${campaign.brandName ? `${campaign.brandName} · ` : ''}${campaign.title}`
                : 'Campaign review'}{' '}
              &middot; Video version {activeVideo.version}
            </p>
          </div>
        </div>
      </div>

      {hasNotices && activeTab !== 'assessment' ? (
        <Alert
          tone={hasPartialBranch ? 'error' : 'info'}
          title={
            hasPartialBranch
              ? 'Partial or incomplete evidence notices'
              : 'Evidence coverage notices'
          }
        >
          <div className="space-y-1.5">
            {runData.stepStates.videoUnderstanding === 'failed' ? (
              <p>
                Video understanding failed for this run; visual and OCR evidence could not be
                captured. Checks relying on video visuals are flagged uncertain.
              </p>
            ) : null}
            {runData.stepStates.audioTranscription === 'failed' ? (
              <p>
                Speech transcription failed for this run; spoken transcript segments are
                unavailable.
              </p>
            ) : null}
            {incompleteWarnings.map((warning, idx) => (
              <p key={`warn_${idx}`}>{reviewCopy(warning)}</p>
            ))}
            {coverageLimitations.length > 0 ? (
              <p>
                <strong className="font-medium text-ink">Coverage limitations:</strong>{' '}
                {reviewCopy(coverageLimitations.join(' · '))}
              </p>
            ) : null}
            {undetectedCues.length > 0 ? (
              <p>
                <strong className="font-medium text-ink">Uncertain / undetected cues:</strong>{' '}
                {reviewCopy(undetectedCues.join(' · '))}
              </p>
            ) : null}
          </div>
        </Alert>
      ) : null}

      <div className="space-y-5 w-full">
        {/* Full-width Video Theater */}
        <section className="studio-surface rounded-[14px] p-3 sm:p-4 space-y-3">
          <ReviewVideoPlayer
            video={activeVideo}
            seekRequest={seekRequest}
            markerGroups={timelineMarkerGroups}
            reviewNotes={noteData.query.data ?? []}
            selectedFindingId={selectedFindingId}
            onSelectMarker={handleSelectMarker}
            onTimeUpdateMs={setActiveTimeMs}
            onAddNote={() => openNewNoteRef.current?.()}
          />
          {seekRequest ? (
            <p className="text-[12px] font-medium text-accent-text tabular-nums">
              Synced player to {formatDurationMs(seekRequest.timeMs)}
            </p>
          ) : null}
        </section>

        {/* Unified Action Dock: Assessment (left) · Review Notes · More Views · Email from notes (right) */}
        <Notes
          draftFromFindings={draftFromFindings}
          openNewNote={openNewNoteRef}
          hideInlineAdd
          key={`notes-${runData.id}`}
          videoId={activeVideo.id}
          runId={runData.id}
          findings={findingsQuery.data?.findings}
          seek={handleJumpToTime}
          toolbarLeft={
            <div className="flex flex-wrap items-center gap-2">
              <div role="tablist" aria-label="Review" className="inline-flex items-center gap-2">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'assessment'}
                  onClick={() => {
                    handleTabChange('assessment');
                    openAssessmentModal();
                  }}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-[14px] font-semibold text-[var(--accent-text)] transition-colors hover:bg-[var(--bg-subtle)] aria-selected:border-[var(--accent)] aria-selected:bg-[var(--accent)] aria-selected:text-[var(--accent-foreground)]"
                >
                  Assessment
                </button>
              </div>

              {findingsQuery.data?.summary ? (
                <button
                  type="button"
                  onClick={() => {
                    handleTabChange('assessment');
                    openAssessmentModal();
                  }}
                  className="inline-flex min-h-[44px] lg:min-h-[38px] items-center gap-1.5 rounded-[10px] border border-line-subtle bg-subtle px-3 py-1.5 text-[12px] font-medium text-secondary hover:text-ink transition-colors tabular-nums"
                >
                  <span>
                    {findingsQuery.data.summary.scorePercentage !== null
                      ? `Brief match ${findingsQuery.data.summary.scorePercentage}%`
                      : 'No applicable requirements'}
                  </span>
                  {findingsQuery.data.summary.failedCount + findingsQuery.data.summary.uncertainCount >
                  0 ? (
                    <span className="rounded bg-[var(--warning-subtle)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--warning-text)]">
                      {findingsQuery.data.summary.failedCount +
                        findingsQuery.data.summary.uncertainCount}{' '}
                      to review
                    </span>
                  ) : null}
                </button>
              ) : null}

              {activeTab !== 'assessment' ? (
                <span className="text-[14px] font-medium text-secondary px-1">
                  {TAB_ITEMS.find((t) => t.id === activeTab)?.label}
                </span>
              ) : null}

              <div
                className="relative"
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) setMoreOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setMoreOpen(false);
                    moreButton.current?.focus();
                  }
                }}
              >
                <button
                  type="button"
                  ref={moreButton}
                  aria-label="More review views"
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen(!moreOpen)}
                  className="w-11 h-11 rounded-[10px] bg-surface border border-line-subtle text-ink text-xl font-bold hover:bg-subtle transition-colors"
                >
                  &hellip;
                </button>
                {moreOpen && (
                  <div className="absolute left-0 sm:right-0 sm:left-auto z-30 mt-2 w-52 rounded-xl bg-elevated border border-line-subtle shadow-[var(--shadow-elevated)] p-1">
                    {TAB_ITEMS.map((tab) => (
                      <button
                        type="button"
                        key={tab.id}
                        aria-current={activeTab === tab.id ? 'page' : undefined}
                        className="block w-full min-h-[40px] rounded-lg px-3 py-2 text-left text-[13px] font-medium text-ink hover:bg-subtle aria-[current=page]:bg-accent-subtle aria-[current=page]:text-accent-text transition-colors"
                        onClick={() => {
                          handleTabChange(tab.id);
                          moreButton.current?.focus();
                        }}
                      >
                        {tab.label}
                        {tab.id === 'conflicts' && displayUnresolvedCount > 0 ? ' (open)' : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          }
        />

        {/* Secondary Review Views (Overview / Visuals / Speech / Conflicts) */}
        <main className="space-y-4 min-w-0">
          {activeTab !== 'assessment' ? (
            <>
              <section className="studio-surface rounded-[14px] p-4 sm:p-5 space-y-3">
                <h2 className="text-[15px] font-semibold text-ink">Video details</h2>
                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 text-[13px]">
                  <div>
                    <dt className="text-muted">Audio outcome</dt>
                    <dd className="font-medium text-ink">
                      {formatAudioOutcomeText(runData.audioOutcome)}
                      {runData.audioLanguage ? ` · ${runData.audioLanguage}` : ''}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Updated</dt>
                    <dd className="font-medium text-ink">
                      {formatShortDate(runData.updatedAt)}
                    </dd>
                  </div>
                </dl>
              </section>

              <div className="studio-surface rounded-[14px] p-4 space-y-3">
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search quotes, captions, spoken speech, or objects…"
                    aria-label="Search evidence"
                    className="studio-input w-full min-h-[44px] rounded-[10px] pl-10 pr-4 text-[14px]"
                  />
                </div>

                {sourceOptions.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2" aria-label="Source filters">
                    {sourceOptions.map((option) => {
                      const active = sourceFilter === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSourceFilter(option.id)}
                          className={`inline-flex min-h-[44px] lg:min-h-[38px] items-center rounded-[10px] border px-3.5 py-1.5 text-[13px] font-medium transition-colors ${
                            active
                              ? 'border-[var(--accent-border)] bg-accent-subtle text-accent-text'
                              : 'border-line-subtle bg-subtle text-secondary hover:text-ink'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          {activeTab === 'assessment' ? null : evidenceQuery.isLoading ? (
            <div className="space-y-3">
              <div className="h-24 rounded-[14px] bg-surface border border-line-subtle animate-pulse" />
              <div className="h-24 rounded-[14px] bg-surface border border-line-subtle animate-pulse" />
            </div>
          ) : evidenceQuery.isError ? (
            <Alert tone="error" title="Could not load run evidence">
              <p>
                {evidenceQuery.error instanceof Error
                  ? evidenceQuery.error.message
                  : 'Failed to retrieve evidence.'}
              </p>
            </Alert>
          ) : (
            <div className="space-y-4">
              {/* OVERVIEW TAB */}
              {activeTab === 'overview' ? (
                <>
                  <section className="studio-surface rounded-[14px] p-5 space-y-4">
                    <div className="flex items-start gap-2.5">
                      <Sparkles
                        className="h-5 w-5 text-accent-text shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <h2 className="text-[16px] font-semibold text-ink">Video overview</h2>
                        <p className="text-[14px] leading-relaxed text-secondary">
                          {reviewCopy(
                            summary?.videoSummary ??
                              runData.videoSummary ??
                              'No summary captured for this run.',
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="studio-subtle rounded-xl px-3.5 py-3">
                        <p className="text-[12px] text-secondary">Observations</p>
                        <p className="text-[20px] font-semibold text-ink tabular-nums">
                          {summary?.observationCount ?? observations.length}
                        </p>
                      </div>
                      <div className="studio-subtle rounded-xl px-3.5 py-3">
                        <p className="text-[12px] text-secondary">Transcript segments</p>
                        <p className="text-[20px] font-semibold text-ink tabular-nums">
                          {summary?.transcriptCount ?? transcriptSegments.length}
                        </p>
                      </div>
                      <div className="studio-subtle rounded-xl px-3.5 py-3">
                        <p className="text-[12px] text-secondary">Speech conflicts</p>
                        <p className="text-[20px] font-semibold text-ink tabular-nums">
                          {summary?.conflictCount ?? conflicts.length}
                          {displayUnresolvedCount > 0 ? (
                            <span className="ml-2 text-[12px] font-medium text-[var(--danger-text)]">
                              ({displayUnresolvedCount} open)
                            </span>
                          ) : null}
                        </p>
                      </div>
                    </div>

                    {displayUnresolvedCount > 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-subtle)] px-4 py-3">
                        <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--danger-text)]">
                          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span>
                            {displayUnresolvedCount} spoken speech conflict
                            {displayUnresolvedCount === 1 ? '' : 's'} need reviewer confirmation.
                          </span>
                        </div>
                        <Button variant="secondary" onClick={() => handleTabChange('conflicts')}>
                          Review speech conflicts
                        </Button>
                      </div>
                    ) : null}

                    {findingsSummary ? (
                      <div className="studio-subtle flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
                        <div className="text-[13px] text-ink">
                          <span className="font-semibold">Assessment:</span>{' '}
                          {findingsSummary.satisfiedCount} satisfied · {findingsSummary.failedCount}{' '}
                          failed · {findingsSummary.uncertainCount} uncertain
                          {findingsSummary.mandatoryUnresolvedCount > 0 ? (
                            <span className="ml-2 font-medium text-[var(--danger-text)]">
                              ({findingsSummary.mandatoryUnresolvedCount} mandatory need attention)
                            </span>
                          ) : null}
                        </div>
                        <Button variant="secondary" onClick={() => handleTabChange('assessment')}>
                          Open assessment findings
                        </Button>
                      </div>
                    ) : null}
                  </section>

                  <section className="space-y-3" aria-label="Chronological evidence timeline">
                    {overviewTimeline.length === 0 ? (
                      <EmptyEvidenceState message="No observations or transcript segments matched your current filters." />
                    ) : (
                      overviewTimeline.map((entry) =>
                        entry.kind === 'observation' ? (
                          <ObservationCard
                            key={entry.key}
                            observation={entry.observation}
                            onJump={handleJumpToTime}
                          />
                        ) : (
                          <TranscriptCard
                            key={entry.key}
                            segment={entry.segment}
                            onJump={handleJumpToTime}
                          />
                        ),
                      )
                    )}
                  </section>
                </>
              ) : null}

              {/* VISUALS TAB */}
              {activeTab === 'visuals' ? (
                <section className="space-y-3" aria-label="Visual and OCR evidence">
                  {observations.length === 0 ? (
                    <EmptyEvidenceState message="No visual or on-screen text (OCR) observations matched your current filters." />
                  ) : (
                    observations.map((obs) => (
                      <ObservationCard key={obs.id} observation={obs} onJump={handleJumpToTime} />
                    ))
                  )}
                </section>
              ) : null}

              {/* SPEECH TAB */}
              {activeTab === 'speech' ? (
                <section className="space-y-3" aria-label="Spoken speech and transcript">
                  {runData.audioOutcome === 'silent_audio' ? (
                    <Alert tone="info" title="Silent audio track">
                      <p>
                        Silence was detected across the audio track, so no spoken transcript
                        segments were generated.
                      </p>
                    </Alert>
                  ) : null}

                  {runData.audioOutcome === 'no_audio' ? (
                    <Alert tone="info" title="No audio track detected">
                      <p>
                        This creator video cut does not contain an audio stream. Spoken cues cannot
                        be confirmed from audio.
                      </p>
                    </Alert>
                  ) : null}

                  {overviewTimeline.length === 0 ? (
                    <EmptyEvidenceState message="No spoken audio observations or transcript segments matched your current filters." />
                  ) : (
                    overviewTimeline.map((entry) =>
                      entry.kind === 'observation' ? (
                        <ObservationCard
                          key={entry.key}
                          observation={entry.observation}
                          onJump={handleJumpToTime}
                        />
                      ) : (
                        <TranscriptCard
                          key={entry.key}
                          segment={entry.segment}
                          onJump={handleJumpToTime}
                        />
                      ),
                    )
                  )}
                </section>
              ) : null}

              {/* CONFLICTS TAB */}
              {activeTab === 'conflicts' ? (
                <section className="space-y-3" aria-label="Spoken speech conflicts">
                  <div className="studio-subtle rounded-xl px-4 py-3 text-[13px] text-secondary">
                    Only overlapping spoken speech differences between{' '}
                    <strong className="font-medium text-ink">Spoken audio</strong> and{' '}
                    <strong className="font-medium text-ink">Transcript</strong> appear here.
                    Written overlays (OCR) are compared only inside Visuals.
                  </div>

                  {resolveError ? (
                    <Alert tone="error" title="Resolution could not be saved">
                      <p>{resolveError}</p>
                    </Alert>
                  ) : null}

                  {conflicts.length === 0 ? (
                    <EmptyEvidenceState message="No spoken speech conflicts detected for this video run." />
                  ) : (
                    conflicts.map((conflict) => {
                      const statusBadge = formatConflictStatus(conflict);
                      const isResolving = resolvingConflictId === conflict.id;
                      const isEditingCustom = customEditorConflictId === conflict.id;

                      return (
                        <article
                          key={conflict.id}
                          className="studio-surface rounded-[14px] p-5 space-y-4"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-md border border-line-subtle bg-subtle px-2.5 py-0.5 text-[12px] font-medium text-ink">
                                {formatConflictKind(conflict.kind)}
                              </span>
                              <span
                                className={`rounded-md border px-2.5 py-0.5 text-[12px] font-medium ${statusBadge.badgeClass}`}
                              >
                                {statusBadge.label}
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => handleJumpToTime(conflict.startMs)}
                              className="inline-flex min-h-[44px] lg:min-h-[38px] items-center gap-1.5 rounded-[10px] border border-line-strong bg-surface px-3.5 py-1.5 text-[13px] font-medium text-accent-text hover:bg-accent-subtle transition-colors tabular-nums"
                            >
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              Jump to {formatDurationMs(conflict.startMs)}
                            </button>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div className="rounded-xl border border-line-subtle bg-subtle p-3.5 space-y-1">
                              <p className="text-[12px] font-semibold text-ink">
                                Spoken audio
                              </p>
                              <p className="text-[14px] text-ink leading-relaxed">
                                {conflict.geminiText ?? 'No spoken quote captured by Spoken audio.'}
                              </p>
                            </div>

                            <div className="rounded-xl border border-[var(--success-border)] bg-[var(--success-subtle)] p-3.5 space-y-1">
                              <p className="text-[12px] font-semibold text-[var(--success-text)]">Transcript</p>
                              <p className="text-[14px] text-ink leading-relaxed">
                                {conflict.whisperText ??
                                  'No overlapping transcript segment captured.'}
                              </p>
                            </div>
                          </div>

                          {conflict.resolvedText ? (
                            <div className="rounded-xl border border-[var(--accent-border)] bg-accent-subtle px-4 py-2.5 text-[13px] text-ink">
                              <CheckCircle2
                                className="inline h-4 w-4 text-accent-text mr-1.5 -mt-0.5"
                                aria-hidden="true"
                              />
                              <span className="font-medium">Resolved speech:</span>{' '}
                              {conflict.resolvedText}
                              {conflict.resolutionNote ? (
                                <span className="text-secondary"> — {conflict.resolutionNote}</span>
                              ) : null}
                            </div>
                          ) : null}

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            {conflict.geminiText ? (
                              <Button
                                variant={
                                  conflict.resolutionChoice === 'keep_gemini'
                                    ? 'primary'
                                    : 'secondary'
                                }
                                aria-pressed={conflict.resolutionChoice === 'keep_gemini'}
                                disabled={isResolving}
                                onClick={() =>
                                  void submitConflictResolution(conflict.id, {
                                    choice: 'keep_gemini',
                                  })
                                }
                              >
                                Keep audio
                              </Button>
                            ) : null}

                            {conflict.whisperText ? (
                              <Button
                                variant={
                                  conflict.resolutionChoice === 'keep_whisper'
                                    ? 'primary'
                                    : 'secondary'
                                }
                                aria-pressed={conflict.resolutionChoice === 'keep_whisper'}
                                disabled={isResolving}
                                onClick={() =>
                                  void submitConflictResolution(conflict.id, {
                                    choice: 'keep_whisper',
                                  })
                                }
                              >
                                Keep Transcript
                              </Button>
                            ) : null}

                            <Button
                              variant={
                                conflict.resolutionChoice === 'both_uncertain'
                                  ? 'primary'
                                  : 'secondary'
                              }
                              aria-pressed={conflict.resolutionChoice === 'both_uncertain'}
                              disabled={isResolving}
                              onClick={() =>
                                void submitConflictResolution(conflict.id, {
                                  choice: 'both_uncertain',
                                })
                              }
                            >
                              Both Uncertain
                            </Button>

                            <Button
                              variant={
                                isEditingCustom || conflict.resolutionChoice === 'custom'
                                  ? 'primary'
                                  : 'ghost'
                              }
                              disabled={isResolving}
                              onClick={() => {
                                if (isEditingCustom) {
                                  setCustomEditorConflictId(null);
                                  return;
                                }
                                setCustomEditorConflictId(conflict.id);
                                setCustomTextDraft(
                                  conflict.resolvedText ??
                                    conflict.whisperText ??
                                    conflict.geminiText ??
                                    '',
                                );
                                setCustomNoteDraft(conflict.resolutionNote ?? '');
                              }}
                            >
                              Custom transcript
                            </Button>
                          </div>

                          {isEditingCustom ? (
                            <form
                              className="studio-subtle rounded-xl p-3.5 space-y-3"
                              onSubmit={(event) => {
                                event.preventDefault();
                                if (!customTextDraft.trim()) return;
                                void submitConflictResolution(conflict.id, {
                                  choice: 'custom',
                                  resolvedText: customTextDraft.trim(),
                                  ...(customNoteDraft.trim()
                                    ? { note: customNoteDraft.trim() }
                                    : {}),
                                });
                              }}
                            >
                              <div className="space-y-1">
                                <label
                                  htmlFor={`custom-text-${conflict.id}`}
                                  className="block text-[13px] font-medium text-ink"
                                >
                                  Confirmed spoken phrase
                                </label>
                                <input
                                  id={`custom-text-${conflict.id}`}
                                  type="text"
                                  value={customTextDraft}
                                  onChange={(e) => setCustomTextDraft(e.target.value)}
                                  required
                                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3.5 text-[14px]"
                                />
                              </div>

                              <div className="space-y-1">
                                <label
                                  htmlFor={`custom-note-${conflict.id}`}
                                  className="block text-[13px] font-medium text-secondary"
                                >
                                  Reviewer note (optional)
                                </label>
                                <input
                                  id={`custom-note-${conflict.id}`}
                                  type="text"
                                  value={customNoteDraft}
                                  onChange={(e) => setCustomNoteDraft(e.target.value)}
                                  className="studio-input w-full min-h-[44px] rounded-[10px] px-3.5 text-[14px]"
                                />
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <Button
                                  type="submit"
                                  variant="primary"
                                  disabled={isResolving || !customTextDraft.trim()}
                                >
                                  Save resolution
                                </Button>
                                <Button
                                  variant="secondary"
                                  disabled={isResolving}
                                  onClick={() => setCustomEditorConflictId(null)}
                                >
                                  Cancel
                                </Button>
                              </div>
                            </form>
                          ) : null}
                        </article>
                      );
                    })
                  )}
                </section>
              ) : null}

              {loadMoreError ? (
                <Alert tone="error" title="Could not load additional pages">
                  <p>{loadMoreError}</p>
                </Alert>
              ) : null}

              {nextCursor ? (
                <div className="flex justify-center pt-2">
                  <Button
                    variant="secondary"
                    disabled={isLoadingMore}
                    onClick={() => void handleLoadMore()}
                  >
                    {isLoadingMore ? 'Loading more…' : 'Load more evidence'}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </main>
      </div>

      {/* Focused Assessment Modal */}
      <dialog
        ref={assessmentDialogRef}
        aria-label="Assessment"
        onCancel={(e) => {
          e.preventDefault();
          closeAssessmentModal();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            closeAssessmentModal();
          }
        }}
        className="m-auto w-[min(1200px,calc(100vw-2rem))] max-w-none max-h-[88vh] p-0 overflow-hidden rounded-[18px] border border-line-subtle bg-elevated text-ink shadow-[var(--shadow-elevated)] backdrop:bg-black/60 backdrop:backdrop-blur-[2px]"
      >
        <div className="flex max-h-[88vh] flex-col overflow-hidden">
          <div className="shrink-0 flex items-center justify-between gap-3 border-b border-line-subtle bg-elevated px-5 sm:px-6 py-4">
            <div>
              <h2 className="text-[18px] font-semibold tracking-tight text-ink">
                Requirement assessment
              </h2>
              <p className="text-[12px] text-secondary">
                Review checks, inspect timestamps, override verdicts, or queue creator fixes
              </p>
            </div>
            <button
              type="button"
              onClick={closeAssessmentModal}
              aria-label="Close"
              title="Close"
              className="inline-flex min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-ink transition-colors"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6">
            {assessmentModalOpen ? (
              <AssessmentFindingsPanel
                onConflicts={() => {
                  closeAssessmentModal();
                  handleTabChange('conflicts');
                }}
                key={`assessment-${runData.id}`}
                onDraftFindings={(ids) => {
                  closeAssessmentModal();
                  draftFromFindings.current?.(ids);
                }}
                run={runData}
                data={findingsQuery.data}
                isLoading={findingsQuery.isLoading}
                isError={findingsQuery.isError}
                error={findingsQuery.error}
                activeFilter={findingsFilter}
                onFilterChange={handleFindingsFilterChange}
                selectedFindingId={selectedFindingId}
                onSelectFinding={handleSelectFinding}
                activeFindingIds={activeFindingIds}
                onJump={(ms) => {
                  closeAssessmentModal();
                  handleJumpToTime(ms);
                }}
                onTriggerAssessment={handleTriggerAssessment}
                isTriggeringAssessment={isTriggeringAssessment}
                onOverrideSaved={handleOverrideSaved}
              />
            ) : null}
          </div>
        </div>
      </dialog>
    </div>
  );
}

function ObservationCard({
  observation,
  onJump,
}: {
  observation: ObservationDto;
  onJump: (timeMs: number) => void;
}) {
  const badge = formatSourceLabel(observation.source);

  return (
    <article className="studio-surface rounded-[14px] p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-[12px] font-medium ${badge.badgeClass}`}
          >
            {observation.source === 'gemini_visual' ? (
              <Eye className="h-3 w-3" aria-hidden="true" />
            ) : observation.source === 'gemini_ocr' ? (
              <FileText className="h-3 w-3" aria-hidden="true" />
            ) : observation.source === 'gemini_audio' ? (
              <Mic className="h-3 w-3" aria-hidden="true" />
            ) : null}
            {badge.label}
          </span>

          <span className="text-[12px] text-muted font-mono">{observation.evidenceId}</span>
        </div>

        {observation.startMs !== null ? (
          <button
            type="button"
            onClick={() => onJump(observation.startMs!)}
            className="inline-flex min-h-[44px] lg:min-h-[36px] items-center gap-1.5 rounded-[10px] border border-line-strong bg-surface px-3.5 py-1.5 text-[13px] font-medium text-accent-text hover:bg-accent-subtle transition-colors tabular-nums"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            Jump to {formatDurationMs(observation.startMs)}
            {observation.endMs !== null && observation.endMs !== observation.startMs
              ? ` – ${formatDurationMs(observation.endMs)}`
              : ''}
          </button>
        ) : (
          <span className="text-[12px] text-muted">File-level metadata</span>
        )}
      </div>

      <p className="text-[14px] text-ink leading-relaxed">{observation.content}</p>

      {observation.verbatimText ? (
        <blockquote className="rounded-xl bg-subtle border border-line-subtle px-3.5 py-2 text-[13px] font-medium text-ink">
          “{observation.verbatimText}”
        </blockquote>
      ) : null}

      {observation.uncertainty ? (
        <p className="text-[12px] font-medium text-[var(--warning-text)]">
          Uncertain: {reviewCopy(observation.uncertainty)}
        </p>
      ) : null}
    </article>
  );
}

function TranscriptCard({
  segment,
  onJump,
}: {
  segment: TranscriptSegmentDto;
  onJump: (timeMs: number) => void;
}) {
  const badge = formatSourceLabel(segment.source);

  return (
    <article className="studio-surface rounded-[14px] p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-[12px] font-medium ${badge.badgeClass}`}
          >
            <Mic className="h-3 w-3" aria-hidden="true" />
            {badge.label}
          </span>
          {segment.language ? (
            <span className="rounded-md bg-subtle border border-line-subtle px-2 py-0.5 text-[12px] text-secondary">
              {segment.language}
            </span>
          ) : null}
          <span className="text-[12px] text-muted font-mono">{segment.evidenceId}</span>
        </div>

        <button
          type="button"
          onClick={() => onJump(segment.startMs)}
          className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1.5 rounded-[10px] border border-line-strong bg-surface px-3.5 py-1.5 text-[13px] font-medium text-accent-text hover:bg-accent-subtle transition-colors tabular-nums"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          Jump to {formatDurationMs(segment.startMs)}
          {segment.endMs !== segment.startMs ? ` – ${formatDurationMs(segment.endMs)}` : ''}
        </button>
      </div>

      <p className="text-[14px] text-ink leading-relaxed">{segment.content}</p>

      {segment.uncertainty ? (
        <p className="text-[12px] font-medium text-[var(--warning-text)]">
          Low-confidence speech: {reviewCopy(segment.uncertainty)}
        </p>
      ) : null}
    </article>
  );
}

function EmptyEvidenceState({ message }: { message: string }) {
  return (
    <div className="studio-surface rounded-[14px] border-dashed p-8 text-center text-[14px] text-secondary">
      {message}
    </div>
  );
}
