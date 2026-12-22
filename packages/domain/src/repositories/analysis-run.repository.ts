import type { AnalysisRunState, AnalysisStepState, AudioOutcome, QuotaState } from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { AnalysisRunModel, type AnalysisRunDoc } from '../models/analysis-run.model';
import { QuotaService } from '../services/quota.service';

const quotaService = new QuotaService();

function computeReconciledRunState(run: AnalysisRunDoc): {
  state: AnalysisRunState;
  failureCode: string | null;
  failureMessage: string | null;
} {
  if (run.state === 'cancelled') {
    return {
      state: 'cancelled',
      failureCode: run.failureCode ?? 'RUN_CANCELLED',
      failureMessage: run.failureMessage ?? 'Analysis run cancelled by reviewer.',
    };
  }

  const videoState = run.stepStates.videoUnderstanding;
  const audioState = run.stepStates.audioTranscription;

  if (videoState === 'cancelled' || audioState === 'cancelled') {
    return {
      state: 'cancelled',
      failureCode: run.failureCode ?? 'RUN_CANCELLED',
      failureMessage: run.failureMessage ?? 'Analysis run cancelled by reviewer.',
    };
  }

  const videoDone =
    videoState === 'succeeded' || videoState === 'skipped' || videoState === 'failed';
  const audioDone =
    audioState === 'succeeded' || audioState === 'skipped' || audioState === 'failed';

  if (!videoDone || !audioDone) {
    return {
      state: 'processing',
      failureCode: null,
      failureMessage: null,
    };
  }

  if (videoState === 'failed' && audioState === 'failed') {
    return {
      state: 'failed',
      failureCode: run.failureCode ?? 'MEDIA_PROCESSING_FAILED',
      failureMessage:
        run.failureMessage ?? 'Both video analysis and speech transcription failed.',
    };
  }

  if (videoState === 'failed' || audioState === 'failed') {
    return {
      state: 'partial',
      failureCode: run.failureCode ?? 'MEDIA_PROCESSING_FAILED',
      failureMessage:
        run.failureMessage ??
        'One analysis branch failed while the other succeeded. Retry the failed branch or proceed with uncertain checks.',
    };
  }

  return {
    state: 'ready',
    failureCode: null,
    failureMessage: null,
  };
}

export class AnalysisRunRepository {
  async createQueued(
    input: {
      workspaceId: string;
      campaignId: string;
      videoId: string;
      videoVersion: number;
      videoSha256: string;
      briefId: string;
      briefRevision: number;
      confirmedRequirementCount: number;
      inputHash: string;
      createdBy: string;
      quotaState?: QuotaState;
      isSample?: boolean;
      modelIds?: {
        videoUnderstanding: string | null;
        audioTranscription: string | null;
        assessment: string | null;
      };
      promptVersions?: {
        videoUnderstanding: string | null;
        audioTranscription: string | null;
        assessment: string | null;
      };
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc> {
    const docs = await AnalysisRunModel.create(
      [
        {
          _id: createId('run'),
          workspaceId: input.workspaceId,
          campaignId: input.campaignId,
          videoId: input.videoId,
          videoVersion: input.videoVersion,
          videoSha256: input.videoSha256,
          briefId: input.briefId,
          briefRevision: input.briefRevision,
          confirmedRequirementCount: input.confirmedRequirementCount,
          inputHash: input.inputHash,
          state: 'queued',
          stepStates: {
            mediaValidation: 'succeeded',
            videoUnderstanding: 'pending',
            audioTranscription: 'pending',
            assessment: 'pending',
          },
          audioOutcome: 'pending',
          audioLanguage: null,
          videoSummary: null,
          coverageLimitations: [],
          undetectedCues: [],
          incompleteEvidenceWarnings: [],
          proceedWithPartialEvidence: false,
          uncertainChecksFlagged: false,
          modelIds: input.modelIds ?? {
            videoUnderstanding: null,
            audioTranscription: null,
            assessment: null,
          },
          promptVersions: input.promptVersions ?? {
            videoUnderstanding: null,
            audioTranscription: null,
            assessment: null,
          },
          activeRemoteUploads: [],
          attempts: 0,
          quotaState: input.quotaState ?? 'none',
          isSample: input.isSample ?? false,
          failureCode: null,
          failureMessage: null,
          createdBy: input.createdBy,
        },
      ],
      session ? { session } : undefined
    );

    const created = docs[0];
    if (!created) {
      throw new Error('Failed to create analysis run record.');
    }
    return created.toObject();
  }

  async findByIdInWorkspace(
    workspaceId: string,
    runId: string,
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    return AnalysisRunModel.findOne({ _id: runId, workspaceId })
      .session(session ?? null)
      .lean();
  }

  async listByCampaignInWorkspace(
    workspaceId: string,
    campaignId: string
  ): Promise<AnalysisRunDoc[]> {
    return AnalysisRunModel.find({ workspaceId, campaignId })
      .sort({ createdAt: -1 })
      .lean();
  }

  async reconcileRunState(
    workspaceId: string,
    runId: string,
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    const latest = await this.findByIdInWorkspace(workspaceId, runId, session);
    if (!latest) return null;

    const computed = computeReconciledRunState(latest);

    if (computed.state === 'processing') {
      // Only move queued -> processing while at least one branch is non-terminal;
      // prevents stale parallel completions from regressing a newly finalized state.
      await AnalysisRunModel.findOneAndUpdate(
        {
          _id: runId,
          workspaceId,
          state: { $in: ['queued', 'processing'] },
          $or: [
            { 'stepStates.videoUnderstanding': { $in: ['pending', 'running'] } },
            { 'stepStates.audioTranscription': { $in: ['pending', 'running'] } },
          ],
        },
        {
          $set: {
            state: 'processing' satisfies AnalysisRunState,
            failureCode: null,
            failureMessage: null,
          },
        },
        { new: true, session: session ?? null }
      ).lean();
    } else if (computed.state === 'ready' || computed.state === 'partial' || computed.state === 'failed') {
      await AnalysisRunModel.findOneAndUpdate(
        {
          _id: runId,
          workspaceId,
          state: { $ne: 'cancelled' },
          'stepStates.videoUnderstanding': { $in: ['succeeded', 'skipped', 'failed'] },
          'stepStates.audioTranscription': { $in: ['succeeded', 'skipped', 'failed'] },
        },
        {
          $set: {
            state: computed.state,
            failureCode: computed.failureCode,
            failureMessage: computed.failureMessage,
          },
        },
        { new: true, session: session ?? null }
      ).lean();

      if (computed.state === 'ready') {
        await quotaService.settleReservedRun(workspaceId, runId, session);
      } else if (computed.state === 'failed') {
        await quotaService.releaseReservedRun(workspaceId, runId, session);
      }
    } else {
      await AnalysisRunModel.findOneAndUpdate(
        { _id: runId, workspaceId },
        {
          $set: {
            state: computed.state,
            failureCode: computed.failureCode,
            failureMessage: computed.failureMessage,
          },
        },
        { new: true, session: session ?? null }
      ).lean();
      if (computed.state === 'cancelled') {
        await quotaService.releaseReservedRun(workspaceId, runId, session);
      }
    }

    return this.findByIdInWorkspace(workspaceId, runId, session);
  }

  async markBranchRunning(input: {
    workspaceId: string;
    runId: string;
    branch: 'videoUnderstanding' | 'audioTranscription';
    modelId?: string | null;
    promptVersion?: string | null;
  }): Promise<AnalysisRunDoc | null> {
    const stepField = `stepStates.${input.branch}`;
    const setFields: Record<string, unknown> = {
      [stepField]: 'running' satisfies AnalysisStepState,
    };

    if (input.modelId !== undefined) {
      setFields[`modelIds.${input.branch}`] = input.modelId;
    }
    if (input.promptVersion !== undefined) {
      setFields[`promptVersions.${input.branch}`] = input.promptVersion;
    }

    const updated = await AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: { $ne: 'cancelled' },
        [stepField]: { $in: ['pending', 'running', 'failed'] },
      },
      { $set: setFields },
      { new: true }
    ).lean();

    if (!updated) return null;
    return this.reconcileRunState(input.workspaceId, input.runId);
  }

  async markVideoBranchSucceeded(
    input: {
      workspaceId: string;
      runId: string;
      videoSummary: string;
      coverageLimitations: string[];
      undetectedCues: string[];
      incompleteEvidenceWarnings?: string[];
      modelId: string | null;
      promptVersion: string | null;
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    const updated = await AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: { $ne: 'cancelled' },
      },
      {
        $set: {
          'stepStates.videoUnderstanding': 'succeeded' satisfies AnalysisStepState,
          videoSummary: input.videoSummary,
          coverageLimitations: input.coverageLimitations,
          undetectedCues: input.undetectedCues,
          incompleteEvidenceWarnings: input.incompleteEvidenceWarnings ?? [],
          'modelIds.videoUnderstanding': input.modelId,
          'promptVersions.videoUnderstanding': input.promptVersion,
        },
      },
      { new: true, session: session ?? null }
    ).lean();

    if (!updated) return null;
    return this.reconcileRunState(input.workspaceId, input.runId, session);
  }

  async markAudioBranchOutcome(
    input: {
      workspaceId: string;
      runId: string;
      stepState: 'succeeded' | 'skipped';
      audioOutcome: AudioOutcome;
      audioLanguage: string | null;
      modelId: string | null;
      promptVersion: string | null;
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    const updated = await AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: { $ne: 'cancelled' },
      },
      {
        $set: {
          'stepStates.audioTranscription': input.stepState,
          audioOutcome: input.audioOutcome,
          audioLanguage: input.audioLanguage,
          'modelIds.audioTranscription': input.modelId,
          'promptVersions.audioTranscription': input.promptVersion,
        },
      },
      { new: true, session: session ?? null }
    ).lean();

    if (!updated) return null;
    return this.reconcileRunState(input.workspaceId, input.runId, session);
  }

  async markBranchFailed(
    input: {
      workspaceId: string;
      runId: string;
      branch: 'videoUnderstanding' | 'audioTranscription';
      failureCode: string;
      failureMessage: string;
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    const stepField = `stepStates.${input.branch}`;
    const setFields: Record<string, unknown> = {
      [stepField]: 'failed' satisfies AnalysisStepState,
      failureCode: input.failureCode,
      failureMessage: input.failureMessage,
    };

    if (input.branch === 'audioTranscription') {
      setFields['audioOutcome'] = 'failed' satisfies AudioOutcome;
    }

    const updated = await AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: { $ne: 'cancelled' },
      },
      { $set: setFields },
      { new: true, session: session ?? null }
    ).lean();

    if (!updated) return null;
    return this.reconcileRunState(input.workspaceId, input.runId, session);
  }

  async resetFailedBranchesForRetry(
    input: {
      workspaceId: string;
      runId: string;
      retryVideo: boolean;
      retryAudio: boolean;
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    const setFields: Record<string, unknown> = {
      state: 'processing' satisfies AnalysisRunState,
      failureCode: null,
      failureMessage: null,
      proceedWithPartialEvidence: false,
      uncertainChecksFlagged: false,
    };
    if (input.retryVideo) {
      setFields['stepStates.videoUnderstanding'] = 'pending' satisfies AnalysisStepState;
    }
    if (input.retryAudio) {
      setFields['stepStates.audioTranscription'] = 'pending' satisfies AnalysisStepState;
      setFields['audioOutcome'] = 'pending' satisfies AudioOutcome;
    }

    return AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: { $in: ['partial', 'failed'] },
      },
      {
        $set: setFields,
        $inc: { attempts: 1 },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async cancelRun(
    workspaceId: string,
    runId: string,
    reason = 'Analysis run cancelled by reviewer.'
  ): Promise<AnalysisRunDoc | null> {
    const current = await this.findByIdInWorkspace(workspaceId, runId);
    if (!current) return null;

    const nextVideo: AnalysisStepState =
      current.stepStates.videoUnderstanding === 'pending' ||
      current.stepStates.videoUnderstanding === 'running'
        ? 'cancelled'
        : current.stepStates.videoUnderstanding;

    const nextAudio: AnalysisStepState =
      current.stepStates.audioTranscription === 'pending' ||
      current.stepStates.audioTranscription === 'running'
        ? 'cancelled'
        : current.stepStates.audioTranscription;

    const cancelledDoc = await AnalysisRunModel.findOneAndUpdate(
      {
        _id: runId,
        workspaceId,
        state: { $in: ['queued', 'processing'] },
      },
      {
        $set: {
          state: 'cancelled' satisfies AnalysisRunState,
          'stepStates.videoUnderstanding': nextVideo,
          'stepStates.audioTranscription': nextAudio,
          ...(nextAudio === 'cancelled'
            ? { audioOutcome: 'cancelled' satisfies AudioOutcome }
            : {}),
          failureCode: 'RUN_CANCELLED',
          failureMessage: reason,
        },
      },
      { new: true }
    ).lean();
    await quotaService.releaseReservedRun(workspaceId, runId);
    return cancelledDoc;
  }

  async markProceedWithPartialEvidence(
    workspaceId: string,
    runId: string,
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    const updated = await AnalysisRunModel.findOneAndUpdate(
      {
        _id: runId,
        workspaceId,
        state: 'partial',
      },
      {
        $set: {
          state: 'ready' satisfies AnalysisRunState,
          proceedWithPartialEvidence: true,
          uncertainChecksFlagged: true,
          failureCode: null,
          failureMessage: null,
        },
      },
      { new: true, session: session ?? null }
    ).lean();
    if (updated) {
      await quotaService.settleReservedRun(workspaceId, runId, session);
    }
    return updated;
  }

  async addActiveRemoteUpload(
    workspaceId: string,
    runId: string,
    provider: 'gemini',
    resourceName: string
  ): Promise<void> {
    await AnalysisRunModel.updateOne(
      { _id: runId, workspaceId },
      {
        $push: {
          activeRemoteUploads: {
            provider,
            resourceName,
            createdAt: new Date(),
          },
        },
      }
    );
  }

  async removeActiveRemoteUpload(
    workspaceId: string,
    runId: string,
    resourceName: string
  ): Promise<void> {
    await AnalysisRunModel.updateOne(
      { _id: runId, workspaceId },
      {
        $pull: {
          activeRemoteUploads: { resourceName },
        },
      }
    );
  }

  async listRunsWithOrphanedRemoteUploads(olderThanMs = 120_000): Promise<AnalysisRunDoc[]> {
    const cutoff = new Date(Date.now() - olderThanMs);
    return AnalysisRunModel.find({
      'activeRemoteUploads.0': { $exists: true },
      updatedAt: { $lt: cutoff },
    })
      .limit(50)
      .lean();
  }

  async markAssessmentRunning(input: {
    workspaceId: string;
    runId: string;
    modelId?: string | null;
    promptVersion?: string | null;
  }): Promise<AnalysisRunDoc | null> {
    const setFields: Record<string, unknown> = {
      'stepStates.assessment': 'running' satisfies AnalysisStepState,
    };
    if (input.modelId !== undefined) {
      setFields['modelIds.assessment'] = input.modelId;
    }
    if (input.promptVersion !== undefined) {
      setFields['promptVersions.assessment'] = input.promptVersion;
    }

    return AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: 'ready',
        'stepStates.assessment': { $in: ['pending', 'running', 'failed'] },
      },
      { $set: setFields },
      { new: true }
    ).lean();
  }

  async markAssessmentSucceeded(
    input: {
      workspaceId: string;
      runId: string;
      modelId: string | null;
      promptVersion: string | null;
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    return AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: { $ne: 'cancelled' },
      },
      {
        $set: {
          'stepStates.assessment': 'succeeded' satisfies AnalysisStepState,
          'modelIds.assessment': input.modelId,
          'promptVersions.assessment': input.promptVersion,
        },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async markAssessmentFailed(
    input: {
      workspaceId: string;
      runId: string;
      failureCode: string;
      failureMessage: string;
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    return AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: { $ne: 'cancelled' },
      },
      {
        $set: {
          'stepStates.assessment': 'failed' satisfies AnalysisStepState,
          failureCode: input.failureCode,
          failureMessage: input.failureMessage,
        },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async resetAssessmentPending(
    input: {
      workspaceId: string;
      runId: string;
    },
    session?: ClientSession
  ): Promise<AnalysisRunDoc | null> {
    return AnalysisRunModel.findOneAndUpdate(
      {
        _id: input.runId,
        workspaceId: input.workspaceId,
        state: 'ready',
      },
      {
        $set: {
          'stepStates.assessment': 'pending' satisfies AnalysisStepState,
          failureCode: null,
          failureMessage: null,
        },
      },
      { new: true, session: session ?? null }
    ).lean();
  }
}
