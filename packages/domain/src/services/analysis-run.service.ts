import type {
  AnalysisRunDto,
  AnalysisRunResponse,
  CreateAnalysisRunInput,
} from '@retake/contracts';
import { CreateAnalysisRunInputSchema } from '@retake/contracts';
import { runWithOptionalTransaction } from '../db/connection';
import { AppError } from '../errors/app-error';
import { hashSha256 } from '../ids/id-generator';
import type { AnalysisRunDoc } from '../models/analysis-run.model';
import type { JobRecordDoc } from '../models/job-record.model';
import { VIDEO_OBSERVATION_PROMPT_VERSION, WHISPER_PROMPT_VERSION } from '../prompts/video-analysis.prompt';
import { AnalysisRunRepository } from '../repositories/analysis-run.repository';
import { AuditRepository } from '../repositories/audit.repository';
import { BriefRepository } from '../repositories/brief.repository';
import { EvidenceRepository } from '../repositories/evidence.repository';
import { JobRepository } from '../repositories/job.repository';
import { RequirementRepository } from '../repositories/requirement.repository';
import { VideoRepository } from '../repositories/video.repository';
import { toJobDto } from './job.service';
import { QuotaService } from './quota.service';

export function toAnalysisRunDto(doc: AnalysisRunDoc): AnalysisRunDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    campaignId: doc.campaignId,
    videoId: doc.videoId,
    videoVersion: doc.videoVersion,
    briefId: doc.briefId,
    briefRevision: doc.briefRevision,
    confirmedRequirementCount: doc.confirmedRequirementCount,
    inputHash: doc.inputHash,
    state: doc.state,
    stepStates: doc.stepStates,
    audioOutcome: doc.audioOutcome,
    audioLanguage: doc.audioLanguage,
    videoSummary: doc.videoSummary,
    coverageLimitations: doc.coverageLimitations,
    undetectedCues: doc.undetectedCues,
    incompleteEvidenceWarnings: doc.incompleteEvidenceWarnings ?? [],
    proceedWithPartialEvidence: doc.proceedWithPartialEvidence,
    uncertainChecksFlagged: doc.uncertainChecksFlagged,
    modelIds: doc.modelIds,
    promptVersions: doc.promptVersions,
    attempts: doc.attempts,
    quotaState: doc.quotaState ?? 'none',
    isSample: doc.isSample ?? false,
    failureCode: doc.failureCode,
    failureMessage: doc.failureMessage,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export interface Stage4DispatchCallbacks {
  enqueueAnalyzeVideo: (job: JobRecordDoc) => Promise<void>;
  enqueueTranscribeAudio: (job: JobRecordDoc) => Promise<void>;
  geminiModelId?: string;
  whisperModelId?: string;
}

export class AnalysisRunService {
  constructor(
    private readonly videoRepo = new VideoRepository(),
    private readonly briefRepo = new BriefRepository(),
    private readonly requirementRepo = new RequirementRepository(),
    private readonly runRepo = new AnalysisRunRepository(),
    private readonly auditRepo = new AuditRepository(),
    private readonly jobRepo = new JobRepository(),
    private readonly evidenceRepo = new EvidenceRepository(),
    private readonly quotaService = new QuotaService()
  ) {}

  async createRun(input: {
    workspaceId: string;
    actorId: string;
    videoId: string;
    body: CreateAnalysisRunInput;
    stage4Dispatch?: Stage4DispatchCallbacks;
  }): Promise<AnalysisRunResponse> {
    const parsed = CreateAnalysisRunInputSchema.safeParse(input.body);
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid analysis run payload.'
      );
    }

    const { run, jobs } = await runWithOptionalTransaction(async (session) => {
      const video = await this.videoRepo.findByIdInWorkspace(
        input.workspaceId,
        input.videoId,
        session
      );
      if (!video) {
        throw AppError.notFound('Video version not found.');
      }

      if (video.processingState !== 'ready' || !video.sha256) {
        throw AppError.conflict(
          'VIDEO_NOT_READY',
          'Wait until video format verification succeeds before starting a run.'
        );
      }

      const brief = await this.briefRepo.findByIdInWorkspace(
        input.workspaceId,
        parsed.data.briefId,
        session
      );
      if (!brief) {
        throw AppError.notFound('Brief revision not found.');
      }

      if (brief.campaignId !== video.campaignId) {
        throw AppError.badRequest(
          'VALIDATION_ERROR',
          'The selected brief revision does not belong to the same campaign as this video.'
        );
      }

      if (brief.status !== 'confirmed') {
        throw AppError.conflict(
          'BRIEF_NOT_CONFIRMED',
          'Confirm the brief requirements checklist before starting an analysis run.'
        );
      }

      const reqCount = await this.requirementRepo.countByBriefInWorkspace(
        input.workspaceId,
        brief._id,
        session
      );
      if (reqCount <= 0) {
        throw AppError.unprocessable(
          'REQUIREMENTS_EMPTY',
          'At least one confirmed requirement is required before starting a run.'
        );
      }

      const inputHash = hashSha256(
        `${brief._id}:${brief.requirementsRevision}:${video._id}:${video.sha256}`
      );

      const reservation = await this.quotaService.reserveForNewRun({
        workspaceId: input.workspaceId,
        isSample: parsed.data.isSample ?? false,
        ...(session ? { session } : {}),
      });

      const createdRun = await this.runRepo.createQueued(
        {
          workspaceId: input.workspaceId,
          campaignId: video.campaignId,
          videoId: video._id,
          videoVersion: video.version,
          videoSha256: video.sha256,
          briefId: brief._id,
          briefRevision: brief.revision,
          confirmedRequirementCount: reqCount,
          inputHash,
          createdBy: input.actorId,
          quotaState: reservation.quotaState,
          isSample: reservation.isSample,
          modelIds: {
            videoUnderstanding: input.stage4Dispatch?.geminiModelId ?? null,
            audioTranscription: input.stage4Dispatch?.whisperModelId ?? null,
            assessment: null,
          },
          promptVersions: {
            videoUnderstanding: input.stage4Dispatch ? VIDEO_OBSERVATION_PROMPT_VERSION : null,
            audioTranscription: input.stage4Dispatch ? WHISPER_PROMPT_VERSION : null,
            assessment: null,
          },
        },
        session
      );

      const createdJobs: JobRecordDoc[] = [];
      if (input.stage4Dispatch) {
        const runSuffix = createdRun._id.replace(/^run_/, '');
        const videoJob = await this.jobRepo.createQueued({
          id: `job_${runSuffix}_vid_0`,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          kind: 'analyze_video',
          resourceType: 'analysis_run',
          resourceId: createdRun._id,
          stepLabel: 'Queued for video understanding',
          maxAttempts: 3,
          modelId: input.stage4Dispatch.geminiModelId ?? null,
          promptVersion: VIDEO_OBSERVATION_PROMPT_VERSION,
        });
        const audioJob = await this.jobRepo.createQueued({
          id: `job_${runSuffix}_aud_0`,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          kind: 'transcribe_audio',
          resourceType: 'analysis_run',
          resourceId: createdRun._id,
          stepLabel: 'Queued for speech transcription',
          maxAttempts: 3,
          modelId: input.stage4Dispatch.whisperModelId ?? null,
          promptVersion: WHISPER_PROMPT_VERSION,
        });
        createdJobs.push(videoJob, audioJob);
      }

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'analysis_run.created',
          resourceType: 'analysis_run',
          resourceId: createdRun._id,
          metadata: {
            videoId: video._id,
            videoVersion: video.version,
            briefId: brief._id,
            briefRevision: brief.revision,
            confirmedRequirementCount: reqCount,
          },
        },
        session
      );

      return { run: createdRun, jobs: createdJobs };
    });

    if (input.stage4Dispatch && jobs.length === 2) {
      const [videoJob, audioJob] = jobs as [JobRecordDoc, JobRecordDoc];
      const dispatchResults = await Promise.allSettled([
        input.stage4Dispatch.enqueueAnalyzeVideo(videoJob),
        input.stage4Dispatch.enqueueTranscribeAudio(audioJob),
      ]);

      if (dispatchResults[0].status === 'rejected') {
        await this.jobRepo.markFailed(videoJob._id, {
          failureCode: 'INTERNAL_ERROR',
          failureMessage: 'Could not queue video understanding job.',
          retryable: true,
        });
        await this.runRepo.markBranchFailed({
          workspaceId: input.workspaceId,
          runId: run._id,
          branch: 'videoUnderstanding',
          failureCode: 'INTERNAL_ERROR',
          failureMessage: 'Could not queue video understanding job.',
        });
      }

      if (dispatchResults[1].status === 'rejected') {
        await this.jobRepo.markFailed(audioJob._id, {
          failureCode: 'INTERNAL_ERROR',
          failureMessage: 'Could not queue audio transcription job.',
          retryable: true,
        });
        await this.runRepo.markBranchFailed({
          workspaceId: input.workspaceId,
          runId: run._id,
          branch: 'audioTranscription',
          failureCode: 'INTERNAL_ERROR',
          failureMessage: 'Could not queue audio transcription job.',
        });
      }

      if (
        dispatchResults[0].status === 'rejected' &&
        dispatchResults[1].status === 'rejected'
      ) {
        throw dispatchResults[0].reason;
      }

      const freshRun =
        (await this.runRepo.findByIdInWorkspace(input.workspaceId, run._id)) ?? run;
      const freshJobs = await this.jobRepo.listByResourceInWorkspace(
        input.workspaceId,
        run._id
      );

      return {
        run: toAnalysisRunDto(freshRun),
        jobs: freshJobs.map(toJobDto),
        evidenceCounts: { observations: 0, transcriptSegments: 0 },
      };
    }

    return {
      run: toAnalysisRunDto(run),
    };
  }

  async getRun(input: { workspaceId: string; runId: string }): Promise<AnalysisRunDto> {
    const run = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!run) {
      throw AppError.notFound('Analysis run not found.');
    }
    return toAnalysisRunDto(run);
  }

  async getRunStatus(input: {
    workspaceId: string;
    runId: string;
  }): Promise<AnalysisRunResponse> {
    const run = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!run) {
      throw AppError.notFound('Analysis run not found.');
    }

    const [jobs, evidenceCounts] = await Promise.all([
      this.jobRepo.listByResourceInWorkspace(input.workspaceId, run._id),
      this.evidenceRepo.countByRunInWorkspace(input.workspaceId, run._id),
    ]);

    return {
      run: toAnalysisRunDto(run),
      jobs: jobs.map(toJobDto),
      evidenceCounts: {
        observations: evidenceCounts.observations,
        transcriptSegments: evidenceCounts.transcriptSegments,
        conflicts: evidenceCounts.conflicts,
        unresolvedConflicts: evidenceCounts.unresolvedConflicts,
        ...(evidenceCounts.findings > 0 ? { findings: evidenceCounts.findings } : {}),
      },
    };
  }

  async listRunsForCampaign(input: {
    workspaceId: string;
    campaignId: string;
  }): Promise<AnalysisRunDto[]> {
    const runs = await this.runRepo.listByCampaignInWorkspace(
      input.workspaceId,
      input.campaignId
    );
    return runs.map(toAnalysisRunDto);
  }

  async retryFailedSteps(input: {
    workspaceId: string;
    actorId: string;
    runId: string;
    stage4Dispatch: Stage4DispatchCallbacks;
  }): Promise<AnalysisRunResponse> {
    const current = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!current) {
      throw AppError.notFound('Analysis run not found.');
    }

    if (current.state !== 'partial' && current.state !== 'failed') {
      throw AppError.conflict(
        'RUN_NOT_RETRYABLE',
        'Only failed or partially failed runs can retry unsuccessful steps.'
      );
    }

    const retryVideo = current.stepStates.videoUnderstanding === 'failed';
    const retryAudio = current.stepStates.audioTranscription === 'failed';
    if (!retryVideo && !retryAudio) {
      throw AppError.conflict(
        'RUN_NOT_RETRYABLE',
        'There are no failed Stage 4 steps to retry.'
      );
    }

    const { updatedRun, newJobs } = await runWithOptionalTransaction(async (session) => {
      await this.quotaService.reReserveIfReleased({
        workspaceId: input.workspaceId,
        runId: current._id,
        ...(session ? { session } : {}),
      });

      const updated = await this.runRepo.resetFailedBranchesForRetry(
        {
          workspaceId: input.workspaceId,
          runId: current._id,
          retryVideo,
          retryAudio,
        },
        session
      );
      if (!updated) {
        throw AppError.conflict(
          'RUN_NOT_RETRYABLE',
          'Run state changed and could not be retried.'
        );
      }

      const created: JobRecordDoc[] = [];
      const suffix = updated._id.replace(/^run_/, '');
      const retryAttempt = updated.attempts;

      if (retryVideo) {
        const videoJob = await this.jobRepo.createQueued({
          id: `job_${suffix}_vid_${retryAttempt}`,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          kind: 'analyze_video',
          resourceType: 'analysis_run',
          resourceId: updated._id,
          stepLabel: 'Retrying video understanding',
          maxAttempts: 3,
          modelId: input.stage4Dispatch.geminiModelId ?? null,
          promptVersion: VIDEO_OBSERVATION_PROMPT_VERSION,
        });
        created.push(videoJob);
      }

      if (retryAudio) {
        const audioJob = await this.jobRepo.createQueued({
          id: `job_${suffix}_aud_${retryAttempt}`,
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          kind: 'transcribe_audio',
          resourceType: 'analysis_run',
          resourceId: updated._id,
          stepLabel: 'Retrying speech transcription',
          maxAttempts: 3,
          modelId: input.stage4Dispatch.whisperModelId ?? null,
          promptVersion: WHISPER_PROMPT_VERSION,
        });
        created.push(audioJob);
      }

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'analysis_run.retried',
          resourceType: 'analysis_run',
          resourceId: updated._id,
          metadata: { retryVideo, retryAudio, attempt: retryAttempt },
        },
        session
      );

      return { updatedRun: updated, newJobs: created };
    });

    for (const job of newJobs) {
      try {
        if (job.kind === 'analyze_video') {
          await input.stage4Dispatch.enqueueAnalyzeVideo(job);
        } else if (job.kind === 'transcribe_audio') {
          await input.stage4Dispatch.enqueueTranscribeAudio(job);
        }
      } catch {
        await this.jobRepo.markFailed(job._id, {
          failureCode: 'INTERNAL_ERROR',
          failureMessage: 'Could not requeue analysis job.',
          retryable: true,
        });
        await this.runRepo.markBranchFailed({
          workspaceId: input.workspaceId,
          runId: updatedRun._id,
          branch:
            job.kind === 'analyze_video' ? 'videoUnderstanding' : 'audioTranscription',
          failureCode: 'INTERNAL_ERROR',
          failureMessage: 'Could not requeue analysis job.',
        });
      }
    }

    return this.getRunStatus({ workspaceId: input.workspaceId, runId: updatedRun._id });
  }

  async cancelRun(input: {
    workspaceId: string;
    actorId: string;
    runId: string;
  }): Promise<AnalysisRunResponse> {
    const existing = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!existing) {
      throw AppError.notFound('Analysis run not found.');
    }

    await this.jobRepo.cancelActiveForResource(
      input.workspaceId,
      existing._id,
      'Cancelled by reviewer'
    );
    await this.runRepo.cancelRun(input.workspaceId, existing._id);

    await this.auditRepo.record({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'analysis_run.cancelled',
      resourceType: 'analysis_run',
      resourceId: existing._id,
    });

    return this.getRunStatus({ workspaceId: input.workspaceId, runId: existing._id });
  }

  async proceedWithPartialEvidence(input: {
    workspaceId: string;
    actorId: string;
    runId: string;
  }): Promise<AnalysisRunResponse> {
    const existing = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!existing) {
      throw AppError.notFound('Analysis run not found.');
    }

    if (existing.state !== 'partial') {
      throw AppError.conflict(
        'CONFLICT',
        'Partial continuation is only available when one analysis branch succeeded and the other failed.'
      );
    }

    const updated = await this.runRepo.markProceedWithPartialEvidence(
      input.workspaceId,
      existing._id
    );
    if (!updated) {
      throw AppError.conflict('CONFLICT', 'Could not update partial run state.');
    }

    await this.auditRepo.record({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'analysis_run.proceeded_partial',
      resourceType: 'analysis_run',
      resourceId: existing._id,
      metadata: {
        videoUnderstanding: updated.stepStates.videoUnderstanding,
        audioTranscription: updated.stepStates.audioTranscription,
      },
    });

    return this.getRunStatus({ workspaceId: input.workspaceId, runId: existing._id });
  }
}
