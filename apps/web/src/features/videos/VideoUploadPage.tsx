import { reviewCopy } from '@/lib/review-copy';
import { AnalysisProgress } from './AnalysisProgress';
import {
  VIDEO_MAX_FILE_BYTES,
  type AnalysisRunDto,
  type AnalysisRunEvidenceCounts,
  type JobDto,
  type VideoVersionDto,
} from '@retake/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Crown, Film, Play, RefreshCw, Sparkles, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { StepProgress } from '@/components/ui/StepProgress';
import { useOptionalBilling } from '@/features/billing/BillingContext';
import { ApiClientError, apiClient, createIdempotencyKey } from '@/lib/api-client';
import { formatBytes, formatShortDate } from '@/lib/format';
import { AnalysisRunStatusCard } from './AnalysisRunStatusCard';
import { VideoPlayerPreview } from './VideoPlayerPreview';

export function VideoUploadPage() {
  const { id: campaignId = '', briefId: routeBriefId } = useParams<{
    id: string;
    briefId?: string;
  }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const billing = useOptionalBilling();
  const [quotaReachedError, setQuotaReachedError] = useState<string | null>(null);

  const campaignQuery = useQuery({
    queryKey: ['campaign', campaignId],
    queryFn: () => apiClient.getCampaign(campaignId),
    enabled: Boolean(campaignId),
  });

  const targetBriefId = routeBriefId ?? campaignQuery.data?.campaign.currentBriefId ?? null;

  const briefReqsQuery = useQuery({
    queryKey: ['brief-requirements', targetBriefId],
    queryFn: () => apiClient.getBriefRequirements(targetBriefId!),
    enabled: Boolean(targetBriefId),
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

  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [showUploadBox, setShowUploadBox] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [validationJob, setValidationJob] = useState<JobDto | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [isStartingRun, setIsStartingRun] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [createdRun, setCreatedRun] = useState<AnalysisRunDto | null>(null);
  const [createdRunJobs, setCreatedRunJobs] = useState<JobDto[] | undefined>(undefined);
  const [createdRunCounts, setCreatedRunCounts] = useState<AnalysisRunEvidenceCounts | undefined>(
    undefined,
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const runSubmitLockRef = useRef(false);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  const videos = videosQuery.data?.items ?? [];
  const activeVideo: VideoVersionDto | null =
    videos.find((v) => v.id === selectedVideoId) ?? videos[0] ?? null;

  // Poll video validation job every 2s when validating
  useEffect(() => {
    if (!validationJob) return;
    if (validationJob.state !== 'queued' && validationJob.state !== 'running') {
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
        const res = await apiClient.getJob(validationJob.id);
        if (cancelled) return;
        consecutiveErrors = 0;
        setValidationJob(res.job);

        if (
          res.job.state === 'succeeded' ||
          res.job.state === 'failed' ||
          res.job.state === 'cancelled'
        ) {
          await queryClient.invalidateQueries({ queryKey: ['campaign-videos', campaignId] });
          if (res.job.state === 'failed') {
            setUploadError(
              (res.job.failureMessage && reviewCopy(res.job.failureMessage)) ??
                'Video verification failed. Check that the file is a valid MP4 (H.264, VP9, or AV1 video).',
            );
          }
          return;
        }

        scheduleNext(document.visibilityState === 'visible' ? 2000 : 6000);
      } catch {
        if (cancelled) return;
        consecutiveErrors += 1;
        scheduleNext(Math.min(6000, 2000 * consecutiveErrors));
      }
    };

    scheduleNext(document.visibilityState === 'visible' ? 2000 : 6000);
    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [validationJob, campaignId, queryClient]);

  const brief = briefReqsQuery.data?.brief;
  const confirmedRequirements = briefReqsQuery.data?.requirements ?? [];
  const isBriefConfirmed = brief?.status === 'confirmed' && confirmedRequirements.length > 0;

  const cancelUpload = () => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
    setIsUploading(false);
    setUploadPercent(0);
  };

  const startUploadForFile = async (file: File) => {
    if (!campaignId) return;
    cancelUpload();
    setUploadError(null);
    setPendingFile(file);

    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext !== 'mp4' || (file.type && file.type !== 'video/mp4')) {
      setUploadError(
        'Unsupported video format. Upload an MP4 file (H.264, VP9, or AV1 video; optional AAC, Opus, or MP3 audio).',
      );
      return;
    }

    if (file.size <= 0) {
      setUploadError('The selected MP4 file is empty.');
      return;
    }

    if (file.size > VIDEO_MAX_FILE_BYTES) {
      setUploadError(
        'This video exceeds the 150 MB upload limit. Compress or export a smaller MP4.',
      );
      return;
    }

    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setIsUploading(true);
    setUploadPercent(0);

    try {
      const initRes = await apiClient.initVideoUpload(
        campaignId,
        {
          filename: file.name,
          contentType: 'video/mp4',
          declaredSizeBytes: file.size,
        },
        createIdempotencyKey(),
      );

      if (controller.signal.aborted) return;

      await apiClient.uploadVideoToSignedUrl({
        url: initRes.upload.url,
        headers: initRes.upload.headers,
        file,
        signal: controller.signal,
        onProgress: (pct) => setUploadPercent(pct),
      });

      if (controller.signal.aborted) return;

      const completeRes = await apiClient.completeVideoUpload(initRes.video.id);
      setSelectedVideoId(completeRes.video.id);
      setShowUploadBox(false);
      setPendingFile(null);
      if (completeRes.job) {
        setValidationJob(completeRes.job);
      }
      await queryClient.invalidateQueries({ queryKey: ['campaign-videos', campaignId] });
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'ABORTED') {
        return;
      }
      setUploadError(
        err instanceof Error ? err.message : 'Could not complete the video upload. Please retry.',
      );
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
      }
      setIsUploading(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void startUploadForFile(file);
    }
  };

  const handleStartRun = async () => {
    if (!activeVideo || !brief || !isBriefConfirmed || runSubmitLockRef.current) return;
    runSubmitLockRef.current = true;
    setRunError(null);
    setIsStartingRun(true);

    try {
      const res = await apiClient.createAnalysisRun(
        activeVideo.id,
        { briefId: brief.id },
        createIdempotencyKey(),
      );
      if (res.run.state === 'ready')
        navigate(
          '/campaigns/' +
            campaignId +
            '/videos/' +
            res.run.videoId +
            '/review?runId=' +
            res.run.id +
            '&tab=assessment',
        );
      setCreatedRun(res.run);
      setCreatedRunJobs(res.jobs);
      setCreatedRunCounts(res.evidenceCounts);
      setQuotaReachedError(null);
      await queryClient.invalidateQueries({ queryKey: ['campaign-runs', campaignId] });
      await queryClient.invalidateQueries({ queryKey: ['billing-status'] });
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'QUOTA_EXCEEDED') {
        setQuotaReachedError(err.message);
      } else {
        setRunError(err instanceof Error ? err.message : 'Could not analyze video.');
      }
      await queryClient.invalidateQueries({ queryKey: ['billing-status'] });
    } finally {
      runSubmitLockRef.current = false;
      setIsStartingRun(false);
    }
  };

  const isValidating =
    activeVideo?.processingState === 'validating' ||
    (validationJob !== null &&
      (validationJob.state === 'queued' || validationJob.state === 'running'));

  const latestRun = createdRun ?? runsQuery.data?.items[0] ?? null;

  return (
    <div className="w-full space-y-6">
      {isStartingRun && <AnalysisProgress />}
      <div
        className="space-y-5"
        hidden={isStartingRun || latestRun?.state === 'queued' || latestRun?.state === 'processing'}
      >
        <div className="flex items-center justify-between gap-4">
          <Link
            to={
              targetBriefId
                ? `/campaigns/${campaignId}/briefs/${targetBriefId}/requirements`
                : `/campaigns/${campaignId}`
            }
            className="inline-flex items-center gap-1.5 min-h-[44px] text-[14px] font-medium text-secondary hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg px-2 -ml-2"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to requirements
          </Link>
        </div>

        <StepProgress
          current="Video"
          campaignId={campaignId}
          briefId={targetBriefId ?? undefined}
          canAccessRequirements={Boolean(targetBriefId)}
          isRequirementsConfirmed={isBriefConfirmed}
        />

        <header className="space-y-1">
          <h1 className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-ink">
            Upload video
          </h1>
          <p className="text-[14px] text-secondary">
            Choose an MP4 cut, verify playback, and check it against your confirmed requirements.
          </p>
        </header>

        {brief && !isBriefConfirmed ? (
          <Alert
            tone="error"
            title="Confirm requirements before uploading a video"
            actions={
              <Link
                to={`/campaigns/${campaignId}/briefs/${brief.id}/requirements`}
                className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-[10px] text-[14px] font-medium bg-[var(--accent)] text-[var(--accent-foreground)] hover:bg-[var(--accent-hover)] transition-colors"
              >
                Review and confirm requirements
              </Link>
            }
          >
            <p>
              Brief revision {brief.revision} is still a draft. Confirm at least one requirement
              before uploading a cut and starting analysis.
            </p>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-8 studio-surface rounded-[14px] p-5 sm:p-6 space-y-5">
            {videos.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle pb-4">
                <div className="flex flex-wrap items-center gap-2">
                  {videos.map((v) => {
                    const isSelected = activeVideo?.id === v.id && !showUploadBox;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => {
                          setSelectedVideoId(v.id);
                          setShowUploadBox(false);
                          setUploadError(null);
                        }}
                        className={`min-h-[44px] lg:min-h-[38px] rounded-[10px] px-3.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                          isSelected
                            ? 'bg-[var(--accent)] text-[var(--accent-foreground)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:opacity-90 border border-[var(--border-subtle)]'
                        }`}
                      >
                        Cut v{v.version} (
                        {v.processingState === 'ready' ? 'Ready' : v.processingState})
                      </button>
                    );
                  })}
                </div>

                <Button
                  variant="secondary"
                  onClick={() => {
                    setShowUploadBox((prev) => !prev);
                    setUploadError(null);
                  }}
                  disabled={!isBriefConfirmed || isUploading}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  {showUploadBox ? 'Back to selected cut' : 'Upload new cut'}
                </Button>
              </div>
            ) : null}

            <input
              ref={fileInputRef}
              type="file"
              aria-label="Select MP4 video file"
              accept=".mp4,video/mp4"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void startUploadForFile(file);
              }}
            />

            {(!activeVideo || showUploadBox) && !isUploading ? (
              <div className="space-y-3">
                {videos.length > 0 ? (
                  <p className="text-[13px] text-secondary">
                    Each version keeps its own notes.
                  </p>
                ) : null}

                <div
                  onDragEnter={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                  }}
                  onDrop={handleDrop}
                  className={`rounded-xl border-2 border-dashed p-6 sm:p-10 text-center transition-colors ${
                    isDragging
                      ? 'border-accent bg-accent-subtle'
                      : 'border-line-strong bg-subtle'
                  }`}
                >
                  <div className="mx-auto flex max-w-md flex-col items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-surface border border-line-subtle shadow-sm">
                      <Film className="h-5 w-5 text-accent-text" aria-hidden="true" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-[15px] font-medium text-ink">
                        Drop creator MP4 video here
                      </p>
                      <p className="text-[13px] text-secondary">
                        MP4 (H.264, VP9, or AV1; optional AAC, Opus, or MP3) &middot; Up to 150 MB
                        and 3 minutes
                      </p>
                    </div>
                    <Button
                      variant="primary"
                      disabled={!isBriefConfirmed}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Choose MP4 file
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {isUploading ? (
              <div className="studio-subtle rounded-xl p-5 space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium text-ink">
                      Uploading {pendingFile?.name ?? 'video'}
                    </p>
                    <p className="text-[13px] text-secondary tabular-nums">
                      {uploadPercent}% {pendingFile ? `· ${formatBytes(pendingFile.size)}` : ''}
                    </p>
                  </div>
                  <Button variant="secondary" onClick={cancelUpload}>
                    Cancel upload
                  </Button>
                </div>
                <div
                  role="progressbar"
                  aria-label="Video upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={uploadPercent}
                  className="h-2 w-full overflow-hidden rounded-full bg-surface border border-line-subtle"
                >
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-150"
                    style={{ width: `${uploadPercent}%` }}
                  />
                </div>
              </div>
            ) : null}

            {isValidating ? (
              <Alert tone="info" title={'Verifying video format and metadata'}>
                <p>
                  Inspecting MP4 container, video/audio codecs, dimensions, rotation, and duration.
                </p>
              </Alert>
            ) : null}

            {uploadError || activeVideo?.processingState === 'failed' ? (
              <Alert
                tone="error"
                title="Video upload needs attention"
                actions={
                  <>
                    {pendingFile ? (
                      <Button variant="primary" onClick={() => void startUploadForFile(pendingFile)}>
                        <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        Retry upload
                      </Button>
                    ) : null}
                    <Button
                      variant="secondary"
                      disabled={!isBriefConfirmed}
                      onClick={() => {
                        setShowUploadBox(true);
                        fileInputRef.current?.click();
                      }}
                    >
                      Choose another MP4
                    </Button>
                  </>
                }
              >
                <p>
                  {uploadError ??
                    (activeVideo?.failureMessage && reviewCopy(activeVideo.failureMessage)) ??
                    'This video could not be verified.'}
                </p>
              </Alert>
            ) : null}

            {activeVideo && !showUploadBox && activeVideo.processingState === 'ready' ? (
              <div className="space-y-5">
                <VideoPlayerPreview video={activeVideo} />

                {quotaReachedError || (billing?.status && billing.status.remainingAnalyses === 0) ? (
                  <Alert
                    tone="error"
                    title="Analysis limit reached"
                    actions={
                      billing ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button type="button" variant="primary" onClick={billing.openUpgradeModal}>
                            <Crown className="h-4 w-4" aria-hidden="true" />
                            Upgrade to Pro ({billing.status?.proPriceDisplay ?? '$49/mo'})
                          </Button>
                          {(billing.status?.freeSampleUsed ?? 0) === 0 ? (
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={billing.isLaunchingSample}
                              onClick={() => void billing.launchSample()}
                            >
                              <Sparkles className="h-4 w-4" aria-hidden="true" />
                              Try free sample
                            </Button>
                          ) : null}
                        </div>
                      ) : undefined
                    }
                  >
                    <p>
                      {quotaReachedError ??
                        `You have used all ${billing?.status?.analysisLimit ?? 3} analyses on your ${
                          billing?.status?.planTier === 'pro' ? 'Pro' : 'Free'
                        } plan. Existing notes and drafts stay accessible.`}
                    </p>
                  </Alert>
                ) : runError ? (
                  <Alert tone="error" title="Could not start analysis run">
                    <p>{runError}</p>
                  </Alert>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line-subtle pt-4">
                  <div className="space-y-0.5 text-[13px] text-secondary tabular-nums">
                    <p>
                      Cut v{activeVideo.version} · {activeVideo.originalFilename} · Verified{' '}
                      {activeVideo.validatedAt ? formatShortDate(activeVideo.validatedAt) : ''}
                    </p>
                    {billing?.status ? (
                      <p className="text-[12px] text-muted">
                        {billing.status.planTier === 'pro' ? 'Pro' : 'Free'} quota:{' '}
                        <span className="font-medium text-ink">
                          {billing.status.remainingAnalyses} of {billing.status.analysisLimit} left
                        </span>
                      </p>
                    ) : null}
                  </div>
                  <Button
                    variant="primary"
                    onClick={() => void handleStartRun()}
                    disabled={
                      !isBriefConfirmed ||
                      isStartingRun ||
                      (billing?.status !== undefined && billing.status.remainingAnalyses <= 0)
                    }
                    aria-busy={isStartingRun}
                  >
                    <Play className="h-4 w-4" aria-hidden="true" />
                    {isStartingRun ? 'Starting…' : 'Analyze video'}
                  </Button>
                </div>
              </div>
            ) : null}
          </section>

          <aside className="lg:col-span-4 space-y-4">
            {brief && isBriefConfirmed ? (
              <div className="studio-surface rounded-[14px] p-5 space-y-2">
                <p className="text-[12px] font-semibold uppercase tracking-wider text-muted">
                  Bound checklist
                </p>
                <p className="text-[15px] font-semibold text-ink">
                  Brief Revision {brief.revision} · Confirmed
                </p>
                <p className="text-[13px] text-secondary tabular-nums">
                  {confirmedRequirements.length}{' '}
                  {confirmedRequirements.length === 1 ? 'requirement' : 'requirements'} locked for
                  comparison.
                </p>
              </div>
            ) : null}

            {latestRun &&
            !isStartingRun &&
            latestRun.state !== 'queued' &&
            latestRun.state !== 'processing' ? (
              <AnalysisRunStatusCard
                initialRun={latestRun}
                initialJobs={createdRun?.id === latestRun.id ? createdRunJobs : undefined}
                initialCounts={createdRun?.id === latestRun.id ? createdRunCounts : undefined}
                reviewHref={`/campaigns/${campaignId}/videos/${latestRun.videoId}/review?runId=${latestRun.id}&tab=assessment`}
                onOpenReview={(readyRun) =>
                  navigate(
                    `/campaigns/${campaignId}/videos/${readyRun.videoId}/review?runId=${readyRun.id}&tab=assessment`,
                  )
                }
                onReadyAutoContinue={(readyRun) =>
                  navigate(
                    `/campaigns/${campaignId}/videos/${readyRun.videoId}/review?runId=${readyRun.id}&tab=assessment`,
                  )
                }
                onRunUpdated={(updated) => {
                  setCreatedRun(updated);
                  void queryClient.invalidateQueries({ queryKey: ['campaign-runs', campaignId] });
                  void queryClient.invalidateQueries({ queryKey: ['billing-status'] });
                }}
              />
            ) : null}
          </aside>
        </div>
      </div>
      {latestRun && !isStartingRun && (latestRun.state === 'queued' || latestRun.state === 'processing') ? (
        <AnalysisRunStatusCard
          initialRun={latestRun}
          initialJobs={createdRun?.id === latestRun.id ? createdRunJobs : undefined}
          initialCounts={createdRun?.id === latestRun.id ? createdRunCounts : undefined}
          reviewHref={`/campaigns/${campaignId}/videos/${latestRun.videoId}/review?runId=${latestRun.id}&tab=assessment`}
          onOpenReview={(readyRun) =>
            navigate(
              `/campaigns/${campaignId}/videos/${readyRun.videoId}/review?runId=${readyRun.id}&tab=assessment`,
            )
          }
          onReadyAutoContinue={(readyRun) =>
            navigate(
              `/campaigns/${campaignId}/videos/${readyRun.videoId}/review?runId=${readyRun.id}&tab=assessment`,
            )
          }
          onRunUpdated={(updated) => {
            setCreatedRun(updated);
            void queryClient.invalidateQueries({ queryKey: ['campaign-runs', campaignId] });
            void queryClient.invalidateQueries({ queryKey: ['billing-status'] });
          }}
        />
      ) : null}
    </div>
  );
}
