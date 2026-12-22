import type { AnalysisRunState, AnalysisStepState, AudioOutcome, QuotaState } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface ActiveRemoteUploadDoc {
  provider: 'gemini';
  resourceName: string;
  createdAt: Date;
}

export interface AnalysisRunDoc {
  _id: string;
  workspaceId: string;
  campaignId: string;
  videoId: string;
  videoVersion: number;
  videoSha256: string;
  briefId: string;
  briefRevision: number;
  confirmedRequirementCount: number;
  inputHash: string;
  state: AnalysisRunState;
  stepStates: {
    mediaValidation: AnalysisStepState;
    videoUnderstanding: AnalysisStepState;
    audioTranscription: AnalysisStepState;
    assessment: AnalysisStepState;
  };
  audioOutcome: AudioOutcome;
  audioLanguage: string | null;
  videoSummary: string | null;
  coverageLimitations: string[];
  undetectedCues: string[];
  incompleteEvidenceWarnings: string[];
  proceedWithPartialEvidence: boolean;
  uncertainChecksFlagged: boolean;
  modelIds: {
    videoUnderstanding: string | null;
    audioTranscription: string | null;
    assessment: string | null;
  };
  promptVersions: {
    videoUnderstanding: string | null;
    audioTranscription: string | null;
    assessment: string | null;
  };
  activeRemoteUploads: ActiveRemoteUploadDoc[];
  attempts: number;
  quotaState: QuotaState;
  isSample: boolean;
  failureCode: string | null;
  failureMessage: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const STEP_STATES_ENUM = ['pending', 'running', 'succeeded', 'skipped', 'failed', 'cancelled'];

const AnalysisRunSchema = new Schema<AnalysisRunDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    campaignId: { type: String, required: true },
    videoId: { type: String, required: true },
    videoVersion: { type: Number, required: true },
    briefId: { type: String, required: true },
    briefRevision: { type: Number, required: true },
    confirmedRequirementCount: { type: Number, required: true },
    inputHash: { type: String, required: true },
    state: {
      type: String,
      enum: ['queued', 'processing', 'ready', 'partial', 'failed', 'cancelled'],
      required: true,
      default: 'queued',
    },
    stepStates: {
      type: new Schema(
        {
          mediaValidation: { type: String, enum: STEP_STATES_ENUM, required: true },
          videoUnderstanding: { type: String, enum: STEP_STATES_ENUM, required: true },
          audioTranscription: { type: String, enum: STEP_STATES_ENUM, required: true },
          assessment: { type: String, enum: STEP_STATES_ENUM, required: true },
        },
        { _id: false }
      ),
      required: true,
    },
    audioOutcome: {
      type: String,
      enum: ['pending', 'transcribed', 'silent_audio', 'no_audio', 'failed', 'cancelled'],
      required: true,
      default: 'pending',
    },
    audioLanguage: { type: String, default: null },
    videoSummary: { type: String, default: null },
    coverageLimitations: { type: [String], required: true, default: [] },
    undetectedCues: { type: [String], required: true, default: [] },
    incompleteEvidenceWarnings: { type: [String], required: true, default: [] },
    proceedWithPartialEvidence: { type: Boolean, required: true, default: false },
    uncertainChecksFlagged: { type: Boolean, required: true, default: false },
    modelIds: {
      type: new Schema(
        {
          videoUnderstanding: { type: String, default: null },
          audioTranscription: { type: String, default: null },
          assessment: { type: String, default: null },
        },
        { _id: false }
      ),
      required: true,
      default: () => ({
        videoUnderstanding: null,
        audioTranscription: null,
        assessment: null,
      }),
    },
    promptVersions: {
      type: new Schema(
        {
          videoUnderstanding: { type: String, default: null },
          audioTranscription: { type: String, default: null },
          assessment: { type: String, default: null },
        },
        { _id: false }
      ),
      required: true,
      default: () => ({
        videoUnderstanding: null,
        audioTranscription: null,
        assessment: null,
      }),
    },
    activeRemoteUploads: {
      type: [
        new Schema<ActiveRemoteUploadDoc>(
          {
            provider: { type: String, enum: ['gemini'], required: true },
            resourceName: { type: String, required: true },
            createdAt: { type: Date, required: true, default: () => new Date() },
          },
          { _id: false }
        ),
      ],
      required: true,
      default: [],
    },
    attempts: { type: Number, required: true, default: 0 },
    quotaState: {
      type: String,
      enum: ['none', 'reserved', 'settled', 'released', 'sample'],
      required: true,
      default: 'none',
    },
    isSample: { type: Boolean, required: true, default: false },
    failureCode: { type: String, default: null },
    failureMessage: { type: String, default: null },
    createdBy: { type: String, required: true },
  },
  { timestamps: true, versionKey: false, collection: 'analysis_runs' }
);

AnalysisRunSchema.index({ workspaceId: 1, campaignId: 1, createdAt: -1 });
AnalysisRunSchema.index({ workspaceId: 1, videoId: 1, createdAt: -1 });
AnalysisRunSchema.index({ workspaceId: 1, _id: 1 });

export const AnalysisRunModel: Model<AnalysisRunDoc> =
  (mongoose.models['AnalysisRun'] as Model<AnalysisRunDoc> | undefined) ??
  mongoose.model<AnalysisRunDoc>('AnalysisRun', AnalysisRunSchema);
