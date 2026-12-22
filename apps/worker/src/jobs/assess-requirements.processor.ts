import {
  AnalysisRunRepository,
  AuditRepository,
  buildIndexedEvidence,
  CampaignRepository,
  classifyRequirementEvaluationMode,
  evaluateDeterministicRequirement,
  evaluateManualOffVideoRequirement,
  EvidenceRepository,
  EvidenceService,
  finalizeSemanticFinding,
  FindingRepository,
  JobRepository,
  RequirementRepository,
  runWithOptionalTransaction,
  VideoRepository,
  type EvaluatedFindingCandidate,
} from '@retake/domain';
import { UnrecoverableError } from 'bullmq';
import type { RequirementsAssessorProvider } from '../providers/groq-requirements-assessor';
import { ProviderCallError } from '../providers/provider-errors';

export interface AssessRequirementsJobPayload {
  jobId: string;
  workspaceId: string;
  runId: string;
}

export async function processAssessRequirementsJob(params: {
  payload: AssessRequirementsJobPayload;
  attempt: number;
  assessor: RequirementsAssessorProvider;
  speechToleranceMs?: number;
  runRepo?: AnalysisRunRepository;
  campaignRepo?: CampaignRepository;
  videoRepo?: VideoRepository;
  requirementRepo?: RequirementRepository;
  evidenceRepo?: EvidenceRepository;
  evidenceService?: EvidenceService;
  findingRepo?: FindingRepository;
  jobRepo?: JobRepository;
  auditRepo?: AuditRepository;
  signal?: AbortSignal;
}): Promise<{ completed: boolean; findingCount: number }> {
  const runRepo = params.runRepo ?? new AnalysisRunRepository();
  const campaignRepo = params.campaignRepo ?? new CampaignRepository();
  const videoRepo = params.videoRepo ?? new VideoRepository();
  const requirementRepo = params.requirementRepo ?? new RequirementRepository();
  const evidenceRepo = params.evidenceRepo ?? new EvidenceRepository();
  const evidenceService = params.evidenceService ?? new EvidenceService();
  const findingRepo = params.findingRepo ?? new FindingRepository();
  const jobRepo = params.jobRepo ?? new JobRepository();
  const auditRepo = params.auditRepo ?? new AuditRepository();

  const { jobId, workspaceId, runId } = params.payload;
  const existingJob = await jobRepo.findByIdInWorkspace(workspaceId, jobId);
  if (
    !existingJob ||
    existingJob.state === 'cancelled' ||
    existingJob.state === 'succeeded'
  ) {
    return { completed: false, findingCount: 0 };
  }

  const run = await runRepo.findByIdInWorkspace(workspaceId, runId);
  if (!run || run.state === 'cancelled' || run.state !== 'ready') {
    if (existingJob.state === 'queued' || existingJob.state === 'running') {
      await jobRepo.markCancelled(
        jobId,
        run?.state === 'cancelled'
          ? 'Requirement assessment cancelled'
          : 'Run is not ready for requirement assessment'
      );
    }
    return { completed: false, findingCount: 0 };
  }

  try {
    await jobRepo.markRunning(jobId, params.attempt, 'Assessing confirmed requirements');
    await runRepo.markAssessmentRunning({
      workspaceId,
      runId,
      modelId: params.assessor.modelId,
      promptVersion: params.assessor.promptVersion,
    });

    const [campaign, video, requirements] = await Promise.all([
      campaignRepo.findByIdInWorkspace(workspaceId, run.campaignId),
      videoRepo.findByIdInWorkspace(workspaceId, run.videoId),
      requirementRepo.findByBriefInWorkspace(workspaceId, run.briefId),
    ]);

    if (!campaign || !video || !video.metadata) {
      throw new ProviderCallError({
        code: 'MEDIA_PROCESSING_FAILED',
        statusCode: 404,
        message: 'Required campaign or validated video metadata was not found.',
        retryable: false,
      });
    }

    // Materialize FFprobe metadata observation & speech conflicts if needed before assessing.
    await evidenceRepo.ensureFfprobeObservationForRun({
      workspaceId,
      runId,
      metadata: video.metadata,
    });

    const [observations, segments, initialConflicts] = await Promise.all([
      evidenceRepo.listObservationsByRun(workspaceId, runId),
      evidenceRepo.listTranscriptSegmentsByRun(workspaceId, runId),
      evidenceRepo.listSpeechConflictsByRun(workspaceId, runId),
    ]);
    let conflicts = initialConflicts;

    if (
      conflicts.length === 0 &&
      observations.some((o) => o.source === 'gemini_audio') &&
      segments.length > 0
    ) {
      conflicts = await evidenceService.reconcileSpeechConflictsForRun({
        workspaceId,
        runId,
        ...(params.speechToleranceMs !== undefined
          ? { toleranceMs: params.speechToleranceMs }
          : {}),
      });
    }

    const { items: indexedEvidence, byId: evidenceById } = buildIndexedEvidence(
      observations,
      segments
    );

    const evaluatedFindings: EvaluatedFindingCandidate[] = [];
    const semanticRequirements = [];

    for (const req of requirements) {
      const mode = classifyRequirementEvaluationMode(req);
      if (mode === 'manual_off_video') {
        evaluatedFindings.push(evaluateManualOffVideoRequirement(req));
      } else if (mode === 'deterministic') {
        evaluatedFindings.push(
          evaluateDeterministicRequirement({
            req,
            metadata: video.metadata,
            run,
            observations,
          })
        );
      } else {
        semanticRequirements.push(req);
      }
    }

    let usedModelId: string | null = null;
    let usedPromptVersion: string | null = null;

    if (semanticRequirements.length > 0) {
      const assessorResult = await params.assessor.assessRequirements({
        campaignTitle: campaign.title,
        brandName: campaign.brandName,
        requirements: semanticRequirements,
        evidence: indexedEvidence,
        evidenceById,
        run,
        conflicts,
        ...(params.signal ? { signal: params.signal } : {}),
      });

      usedModelId = assessorResult.modelId;
      usedPromptVersion = assessorResult.promptVersion;

      for (const req of semanticRequirements) {
        const entry = assessorResult.resolvedByReqId.get(req._id) ?? null;
        evaluatedFindings.push(
          finalizeSemanticFinding({
            req,
            entry,
            run,
            conflicts,
            modelId: assessorResult.modelId,
            promptVersion: assessorResult.promptVersion,
          })
        );
      }
    } else {
      usedModelId = 'deterministic/code-only';
      usedPromptVersion = 'deterministic_v1';
    }

    evaluatedFindings.sort((a, b) => a.requirementOrderIndex - b.requirementOrderIndex);

    const latestRun = await runRepo.findByIdInWorkspace(workspaceId, runId);
    if (!latestRun || latestRun.state === 'cancelled') {
      await jobRepo.markCancelled(jobId, 'Requirement assessment cancelled');
      return { completed: false, findingCount: 0 };
    }

    const savedCount = await runWithOptionalTransaction(async (session) => {
      const saved = await findingRepo.replaceFindingsForRun(
        {
          workspaceId,
          runId,
          campaignId: run.campaignId,
          videoId: run.videoId,
          videoVersion: run.videoVersion,
          briefId: run.briefId,
          briefRevision: run.briefRevision,
          findings: evaluatedFindings,
        },
        session
      );

      await runRepo.markAssessmentSucceeded(
        {
          workspaceId,
          runId,
          modelId: usedModelId,
          promptVersion: usedPromptVersion,
        },
        session
      );

      await jobRepo.markSucceeded(
        jobId,
        {
          modelId: usedModelId,
          promptVersion: usedPromptVersion,
          stepLabel: `Assessed ${saved.length} confirmed requirement${saved.length === 1 ? '' : 's'}`,
        },
        session
      );

      await auditRepo.record(
        {
          workspaceId,
          actorId: latestRun.createdBy,
          action: 'analysis_run.assessment_succeeded',
          resourceType: 'analysis_run',
          resourceId: runId,
          metadata: {
            jobId,
            findingCount: saved.length,
            modelId: usedModelId,
            promptVersion: usedPromptVersion,
          },
        },
        session
      );

      return saved.length;
    });

    return { completed: true, findingCount: savedCount };
  } catch (err) {
    const providerErr = err instanceof ProviderCallError ? err : null;
    const failureCode = providerErr ? providerErr.code : 'INTERNAL_ERROR';
    const failureMessage =
      err instanceof Error
        ? err.message
        : 'Requirement assessment failed. Retry assessment.';
    const isRetryable = providerErr ? providerErr.retryable : false;

    const canRetryMore = isRetryable && params.attempt < existingJob.maxAttempts;
    if (canRetryMore) {
      await jobRepo.markRunning(
        jobId,
        params.attempt,
        `Temporary issue (${failureCode}); retrying requirement assessment`
      );
      throw err;
    }

    await runWithOptionalTransaction(async (session) => {
      await jobRepo.markFailed(jobId, {
        failureCode,
        failureMessage,
        retryable: isRetryable,
        attempts: params.attempt,
        stepLabel: 'Requirement assessment failed',
      });

      await runRepo.markAssessmentFailed(
        {
          workspaceId,
          runId,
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
  }
}
