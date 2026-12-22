import {
  OverrideFindingInputSchema,
  type AnalysisRunResponse,
  type FindingDto,
  type GetRunFindingsResponse,
  type OverrideFindingInput,
  type OverrideFindingResponse,
  type RunReviewResponse,
} from '@retake/contracts';
import { AppError } from '../errors/app-error';
import type { FindingDoc } from '../models/finding.model';
import type { JobRecordDoc } from '../models/job-record.model';
import { computeFindingsSummary } from '../policies/requirement-assessment';
import { buildReviewMarkersFromFindings } from '../policies/review-timeline';
import { assertSafeRequirementText } from '../policies/requirements-processing';
import { ASSESSMENT_PROMPT_VERSION } from '../prompts/requirement-assessment.prompt';
import { AnalysisRunRepository } from '../repositories/analysis-run.repository';
import { AuditRepository } from '../repositories/audit.repository';
import { EvidenceRepository } from '../repositories/evidence.repository';
import { FindingRepository } from '../repositories/finding.repository';
import { JobRepository } from '../repositories/job.repository';
import { VideoRepository } from '../repositories/video.repository';
import { AnalysisRunService, toAnalysisRunDto } from './analysis-run.service';
import { toJobDto } from './job.service';
import { toVideoVersionDto } from './video.service';

export function toFindingDto(doc: FindingDoc): FindingDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    runId: doc.runId,
    campaignId: doc.campaignId,
    videoId: doc.videoId,
    videoVersion: doc.videoVersion,
    briefId: doc.briefId,
    briefRevision: doc.briefRevision,
    requirementId: doc.requirementId,
    requirementOrderIndex: doc.requirementOrderIndex,
    requirementLabel: doc.requirementLabel,
    requirementRule: doc.requirementRule,
    requirementCategory: doc.requirementCategory,
    requirementModality: doc.requirementModality,
    requirementPriority: doc.requirementPriority,
    requirementVerificationMode: doc.requirementVerificationMode,
    evaluationMode: doc.evaluationMode,
    verdict: doc.verdict,
    effectiveVerdict: doc.effectiveVerdict,
    confidence: doc.confidence,
    rationale: doc.rationale,
    suggestedFix: doc.suggestedFix,
    suggestedInsertMs: doc.suggestedInsertMs,
    evidenceRefs: doc.evidenceRefs,
    occurrenceCount: doc.occurrenceCount,
    uncertaintyReasons: doc.uncertaintyReasons ?? [],
    conflictNotice: doc.conflictNotice,
    modelId: doc.modelId,
    promptVersion: doc.promptVersion,
    override: doc.override
      ? {
          verdict: doc.override.verdict,
          reason: doc.override.reason,
          overriddenBy: doc.override.overriddenBy,
          overriddenAt: doc.override.overriddenAt.toISOString(),
        }
      : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export class AssessmentService {
  constructor(
    private readonly runRepo = new AnalysisRunRepository(),
    private readonly findingRepo = new FindingRepository(),
    private readonly evidenceRepo = new EvidenceRepository(),
    private readonly jobRepo = new JobRepository(),
    private readonly auditRepo = new AuditRepository(),
    private readonly analysisRunService = new AnalysisRunService(),
    private readonly videoRepo = new VideoRepository()
  ) {}

  async getRunFindings(input: {
    workspaceId: string;
    runId: string;
  }): Promise<GetRunFindingsResponse> {
    const run = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!run) {
      throw AppError.notFound('Analysis run not found.');
    }

    const [findingsDocs, counts] = await Promise.all([
      this.findingRepo.listByRunInWorkspace(input.workspaceId, run._id),
      this.evidenceRepo.countByRunInWorkspace(input.workspaceId, run._id),
    ]);

    const findings = findingsDocs.map(toFindingDto);
    const summary = computeFindingsSummary(findings, run, counts.unresolvedConflicts);

    return {
      run: toAnalysisRunDto(run),
      summary,
      findings,
    };
  }

  async getRunReview(input: {
    workspaceId: string;
    runId: string;
  }): Promise<RunReviewResponse> {
    const run = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!run) {
      throw AppError.notFound('Analysis run not found.');
    }

    const [video, findingsDocs, counts] = await Promise.all([
      this.videoRepo.findByIdInWorkspace(input.workspaceId, run.videoId),
      this.findingRepo.listByRunInWorkspace(input.workspaceId, run._id),
      this.evidenceRepo.countByRunInWorkspace(input.workspaceId, run._id),
    ]);
    if (!video || !video.metadata) {
      throw AppError.notFound('Associated video version was not found.');
    }

    const findings = findingsDocs.map(toFindingDto);
    const summary = computeFindingsSummary(findings, run, counts.unresolvedConflicts);
    const { markers, markerGroups, wholeVideoFindingIds } = buildReviewMarkersFromFindings({
      findings,
      durationMs: video.metadata.durationMs,
    });

    return {
      run: toAnalysisRunDto(run),
      video: toVideoVersionDto(video),
      summary,
      findings,
      markers,
      markerGroups,
      wholeVideoFindingIds,
      evidenceSummary: {
        videoId: video._id,
        videoVersion: video.version,
        originalFilename: video.originalFilename,
        durationMs: video.metadata.durationMs,
        orientation: video.metadata.orientation,
        audioOutcome: run.audioOutcome,
        audioLanguage: run.audioLanguage,
        videoSummary: run.videoSummary,
        coverageLimitations: run.coverageLimitations ?? [],
        undetectedCues: run.undetectedCues ?? [],
        incompleteEvidenceWarnings: run.incompleteEvidenceWarnings ?? [],
        observationCount: counts.observations,
        transcriptCount: counts.transcriptSegments,
        conflictCount: counts.conflicts,
        unresolvedConflictCount: counts.unresolvedConflicts,
      },
    };
  }

  async overrideFinding(input: {
    workspaceId: string;
    actorId: string;
    findingId: string;
    body: OverrideFindingInput;
  }): Promise<OverrideFindingResponse> {
    const parsed = OverrideFindingInputSchema.safeParse(input.body);
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid finding override payload.'
      );
    }

    const reason = parsed.data.reason.trim();
    assertSafeRequirementText(reason, 'finding.override.reason');

    const existing = await this.findingRepo.findByIdInWorkspace(
      input.workspaceId,
      input.findingId
    );
    if (!existing) {
      throw AppError.notFound('Requirement finding was not found.');
    }

    const updated = await this.findingRepo.applyOverride({
      workspaceId: input.workspaceId,
      findingId: existing._id,
      verdict: parsed.data.verdict,
      reason,
      actorId: input.actorId,
    });
    if (!updated) {
      throw AppError.notFound('Requirement finding was not found.');
    }

    await this.auditRepo.record({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'finding.overridden',
      resourceType: 'analysis_run',
      resourceId: existing.runId,
      metadata: {
        findingId: existing._id,
        requirementId: existing.requirementId,
        originalVerdict: existing.verdict,
        overriddenVerdict: parsed.data.verdict,
      },
    });

    const run = await this.runRepo.findByIdInWorkspace(input.workspaceId, existing.runId);
    if (!run) {
      throw AppError.notFound('Associated analysis run was not found.');
    }

    const [allFindingsDocs, counts] = await Promise.all([
      this.findingRepo.listByRunInWorkspace(input.workspaceId, existing.runId),
      this.evidenceRepo.countByRunInWorkspace(input.workspaceId, existing.runId),
    ]);
    const findings = allFindingsDocs.map(toFindingDto);
    const summary = computeFindingsSummary(findings, run, counts.unresolvedConflicts);

    return {
      finding: toFindingDto(updated),
      summary,
    };
  }

  /**
   * Idempotently creates and dispatches a Stage 6 `assess_requirements` job when Stage 4 evidence is ready.
   * Returns null if another branch already claimed/created the assessment job for this run.
   */
  async dispatchAssessmentIfReady(input: {
    workspaceId: string;
    actorId: string;
    runId: string;
    enqueueAssessRequirements: (job: JobRecordDoc) => Promise<void>;
    groqModelId?: string;
    forceRetry?: boolean;
  }): Promise<AnalysisRunResponse | null> {
    const run = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!run) {
      throw AppError.notFound('Analysis run not found.');
    }

    if (run.state !== 'ready') {
      throw AppError.conflict(
        'RUN_NOT_READY',
        'Complete or proceed past Stage 4 evidence collection before assessing requirements.'
      );
    }

    if (
      !input.forceRetry &&
      (run.stepStates.assessment === 'running' || run.stepStates.assessment === 'succeeded')
    ) {
      return this.analysisRunService.getRunStatus({
        workspaceId: input.workspaceId,
        runId: run._id,
      });
    }

    const existingJobs = await this.jobRepo.listByResourceInWorkspace(
      input.workspaceId,
      run._id
    );
    const activeAssessmentJob = existingJobs.find(
      (j) =>
        j.kind === 'assess_requirements' &&
        (j.state === 'queued' || j.state === 'running')
    );
    if (activeAssessmentJob) {
      return this.analysisRunService.getRunStatus({
        workspaceId: input.workspaceId,
        runId: run._id,
      });
    }

    if (input.forceRetry && run.stepStates.assessment === 'failed') {
      await this.runRepo.resetAssessmentPending({
        workspaceId: input.workspaceId,
        runId: run._id,
      });
    }

    const assessAttempt = existingJobs.filter((j) => j.kind === 'assess_requirements').length;
    const suffix = run._id.replace(/^run_/, '');
    const deterministicJobId = `job_${suffix}_assess_${assessAttempt}`;

    let createdJob: JobRecordDoc;
    try {
      createdJob = await this.jobRepo.createQueued({
        id: deterministicJobId,
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        kind: 'assess_requirements',
        resourceType: 'analysis_run',
        resourceId: run._id,
        stepLabel: 'Queued for GPT OSS requirement assessment',
        maxAttempts: 3,
        modelId: input.groqModelId ?? null,
        promptVersion: ASSESSMENT_PROMPT_VERSION,
      });
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === 11000) {
        return null;
      }
      throw err;
    }

    try {
      await input.enqueueAssessRequirements(createdJob);
    } catch {
      await this.jobRepo.markFailed(createdJob._id, {
        failureCode: 'INTERNAL_ERROR',
        failureMessage: 'Could not queue requirement assessment job.',
        retryable: true,
      });
      await this.runRepo.markAssessmentFailed({
        workspaceId: input.workspaceId,
        runId: run._id,
        failureCode: 'INTERNAL_ERROR',
        failureMessage: 'Could not queue requirement assessment job.',
      });
      throw new AppError({
        code: 'INTERNAL_ERROR',
        statusCode: 500,
        message: 'Could not queue requirement assessment job.',
        retryable: true,
      });
    }

    await this.auditRepo.record({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'analysis_run.assessment_queued',
      resourceType: 'analysis_run',
      resourceId: run._id,
      metadata: { jobId: createdJob._id, attempt: assessAttempt },
    });

    const freshRun =
      (await this.runRepo.findByIdInWorkspace(input.workspaceId, run._id)) ?? run;
    const freshJobs = await this.jobRepo.listByResourceInWorkspace(
      input.workspaceId,
      run._id
    );
    const counts = await this.evidenceRepo.countByRunInWorkspace(
      input.workspaceId,
      run._id
    );

    return {
      run: toAnalysisRunDto(freshRun),
      jobs: freshJobs.map(toJobDto),
      evidenceCounts: {
        observations: counts.observations,
        transcriptSegments: counts.transcriptSegments,
        conflicts: counts.conflicts,
        unresolvedConflicts: counts.unresolvedConflicts,
        ...(counts.findings > 0 ? { findings: counts.findings } : {}),
      },
    };
  }
}
