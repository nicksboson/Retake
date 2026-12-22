import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AnalysisRunRepository,
  AssessmentService,
  AuditRepository,
  CampaignRepository,
  EvidenceRepository,
  EvidenceService,
  JobRepository,
  RequirementRepository,
  runWithOptionalTransaction,
  VideoRepository,
  type JobRecordDoc,
  type StorageAdapter,
} from '@retake/domain';
import { UnrecoverableError } from 'bullmq';
import type { VideoAnalyzerProvider } from '../providers/gemini-video-analyzer';
import { ProviderCallError } from '../providers/provider-errors';

export interface AnalyzeVideoJobPayload {
  jobId: string;
  workspaceId: string;
  runId: string;
}

export async function processAnalyzeVideoJob(params: {
  payload: AnalyzeVideoJobPayload;
  attempt: number;
  storage: StorageAdapter;
  analyzer: VideoAnalyzerProvider;
  videoRepo?: VideoRepository;
  runRepo?: AnalysisRunRepository;
  campaignRepo?: CampaignRepository;
  requirementRepo?: RequirementRepository;
  evidenceRepo?: EvidenceRepository;
  jobRepo?: JobRepository;
  auditRepo?: AuditRepository;
  evidenceService?: EvidenceService;
  assessmentService?: AssessmentService;
  enqueueAssessRequirements?: (job: JobRecordDoc) => Promise<void>;
  assessmentModelId?: string;
  speechToleranceMs?: number;
}): Promise<{ completed: boolean; observationCount: number }> {
  const videoRepo = params.videoRepo ?? new VideoRepository();
  const runRepo = params.runRepo ?? new AnalysisRunRepository();
  const campaignRepo = params.campaignRepo ?? new CampaignRepository();
  const requirementRepo = params.requirementRepo ?? new RequirementRepository();
  const evidenceRepo = params.evidenceRepo ?? new EvidenceRepository();
  const jobRepo = params.jobRepo ?? new JobRepository();
  const auditRepo = params.auditRepo ?? new AuditRepository();
  const evidenceService = params.evidenceService ?? new EvidenceService();
  const assessmentService = params.assessmentService ?? new AssessmentService();

  const { jobId, workspaceId, runId } = params.payload;
  const existingJob = await jobRepo.findByIdInWorkspace(workspaceId, jobId);
  if (
    !existingJob ||
    existingJob.state === 'cancelled' ||
    existingJob.state === 'succeeded'
  ) {
    return { completed: false, observationCount: 0 };
  }

  const run = await runRepo.findByIdInWorkspace(workspaceId, runId);
  if (
    !run ||
    run.state === 'cancelled' ||
    run.stepStates.videoUnderstanding === 'cancelled' ||
    run.stepStates.videoUnderstanding === 'succeeded'
  ) {
    if (existingJob.state === 'queued' || existingJob.state === 'running') {
      await jobRepo.markCancelled(jobId, 'Video understanding cancelled or already completed');
    }
    return { completed: false, observationCount: 0 };
  }

  const abortController = new AbortController();
  const cancelPollTimer = setInterval(() => {
    void jobRepo
      .findByIdInWorkspace(workspaceId, jobId)
      .then((j) => {
        if (!j || j.state === 'cancelled') {
          abortController.abort();
        }
      })
      .catch(() => undefined);
  }, 1500);

  await jobRepo.markRunning(
    jobId,
    params.attempt,
    'Uploading cut and inspecting visuals with Gemini'
  );
  await runRepo.markBranchRunning({
    workspaceId,
    runId,
    branch: 'videoUnderstanding',
    modelId: params.analyzer.modelId,
    promptVersion: params.analyzer.promptVersion,
  });

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage4-vid-'));
  const localVideoPath = path.join(tempDir, 'source.mp4');

  try {
    const video = await videoRepo.findByIdInWorkspace(workspaceId, run.videoId);
    if (!video || video.processingState !== 'ready' || !video.metadata) {
      throw new ProviderCallError({
        code: 'VIDEO_NOT_READY',
        statusCode: 409,
        message: 'Validated video metadata was not found for this run.',
        retryable: false,
      });
    }

    const head = await params.storage.headObject(video.storageKey);
    if (!head.exists) {
      throw new ProviderCallError({
        code: 'VIDEO_OBJECT_MISSING',
        statusCode: 422,
        message: 'Source MP4 file was missing from private storage.',
        retryable: false,
      });
    }

    await params.storage.downloadToFile(video.storageKey, localVideoPath);

    const [campaign, requirements] = await Promise.all([
      campaignRepo.findByIdInWorkspace(workspaceId, run.campaignId),
      requirementRepo.findByBriefInWorkspace(workspaceId, run.briefId),
    ]);

    const result = await params.analyzer.analyzeVideo({
      localVideoPath,
      displayName: `${run._id}-${video.originalFilename}`,
      durationMs: video.metadata.durationMs,
      campaignTitle: campaign?.title ?? 'Campaign',
      brandName: campaign?.brandName ?? null,
      requirements: requirements.map((req) => ({
        id: req._id,
        label: req.label,
        rule: req.rule,
        category: req.category,
        modality: req.modality,
      })),
      signal: abortController.signal,
      onRemoteUploadRegistered: async (resourceName) => {
        await runRepo.addActiveRemoteUpload(workspaceId, runId, 'gemini', resourceName);
      },
      onRemoteUploadCleared: async (resourceName) => {
        await runRepo.removeActiveRemoteUpload(workspaceId, runId, resourceName);
      },
    });

    // Re-check cancellation right before persistence so cancelled runs remain untouched.
    const [latestJob, latestRun] = await Promise.all([
      jobRepo.findByIdInWorkspace(workspaceId, jobId),
      runRepo.findByIdInWorkspace(workspaceId, runId),
    ]);
    if (
      !latestJob ||
      latestJob.state === 'cancelled' ||
      !latestRun ||
      latestRun.state === 'cancelled' ||
      latestRun.stepStates.videoUnderstanding === 'cancelled'
    ) {
      return { completed: false, observationCount: 0 };
    }

    const saved = await runWithOptionalTransaction(async (session) => {
      const observations = await evidenceRepo.replaceObservationsForRun(
        {
          workspaceId,
          runId,
          modelId: result.modelId,
          promptVersion: result.promptVersion,
          observations: result.analysis.observations,
        },
        session
      );

      await runRepo.markVideoBranchSucceeded(
        {
          workspaceId,
          runId,
          videoSummary: result.analysis.summary,
          coverageLimitations: result.analysis.coverageLimitations,
          undetectedCues: result.analysis.undetectedCues,
          incompleteEvidenceWarnings: result.incompleteWarnings ?? [],
          modelId: result.modelId,
          promptVersion: result.promptVersion,
        },
        session
      );

      await jobRepo.markSucceeded(
        jobId,
        {
          modelId: result.modelId,
          promptVersion: result.promptVersion,
          stepLabel: `Captured ${observations.length} video observation${observations.length === 1 ? '' : 's'}`,
        },
        session
      );

      await auditRepo.record(
        {
          workspaceId,
          actorId: latestRun.createdBy,
          action: 'analysis_run.video_succeeded',
          resourceType: 'analysis_run',
          resourceId: runId,
          metadata: {
            jobId,
            modelId: result.modelId,
            promptVersion: result.promptVersion,
            observationCount: observations.length,
          },
        },
        session
      );

      return observations.length;
    });

    await evidenceService
      .reconcileSpeechConflictsForRun({
        workspaceId,
        runId,
        ...(params.speechToleranceMs !== undefined
          ? { toleranceMs: params.speechToleranceMs }
          : {}),
      })
      .catch(() => undefined);

    if (params.enqueueAssessRequirements) {
      const postCommitRun = await runRepo.findByIdInWorkspace(workspaceId, runId).catch(() => null);
      if (postCommitRun?.state === 'ready' && postCommitRun.stepStates.assessment === 'pending') {
        await assessmentService
          .dispatchAssessmentIfReady({
            workspaceId,
            actorId: postCommitRun.createdBy,
            runId,
            enqueueAssessRequirements: params.enqueueAssessRequirements,
            ...(params.assessmentModelId ? { groqModelId: params.assessmentModelId } : {}),
          })
          .catch(() => undefined);
      }
    }

    return { completed: true, observationCount: saved };
  } catch (err) {
    if (err instanceof ProviderCallError && err.code === 'RUN_CANCELLED') {
      await jobRepo.markCancelled(jobId, 'Video analysis cancelled').catch(() => undefined);
      return { completed: false, observationCount: 0 };
    }

    const latestRun = await runRepo.findByIdInWorkspace(workspaceId, runId).catch(() => null);
    if (latestRun?.state === 'cancelled') {
      await jobRepo.markCancelled(jobId, 'Video analysis cancelled').catch(() => undefined);
      return { completed: false, observationCount: 0 };
    }

    const providerErr = err instanceof ProviderCallError ? err : null;
    const failureCode = providerErr ? providerErr.code : 'MEDIA_PROCESSING_FAILED';
    const failureMessage =
      err instanceof Error
        ? err.message
        : 'Video analysis failed. Retry the video analysis branch.';
    const isRetryable = providerErr ? providerErr.retryable : false;

    const canRetryMore = isRetryable && params.attempt < existingJob.maxAttempts;
    if (canRetryMore) {
      await jobRepo.markRunning(
        jobId,
        params.attempt,
        `Temporary issue (${failureCode}); retrying video understanding`
      );
      throw err;
    }

    await runWithOptionalTransaction(async (session) => {
      await jobRepo.markFailed(jobId, {
        failureCode,
        failureMessage,
        retryable: isRetryable,
        attempts: params.attempt,
        stepLabel: 'Video understanding failed',
      });

      await runRepo.markBranchFailed(
        {
          workspaceId,
          runId,
          branch: 'videoUnderstanding',
          failureCode,
          failureMessage,
        },
        session
      );
    });

    if (!isRetryable) {
      throw new UnrecoverableError(failureMessage);
    }

    throw err;
  } finally {
    clearInterval(cancelPollTimer);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
