import type {
  FindingConfidence,
  FindingEvaluationMode,
  FindingEvidenceRef,
  FindingOverride,
  FindingVerdict,
  RequirementCategory,
  RequirementModality,
  RequirementPriority,
  RequirementVerificationMode,
} from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface FindingDoc {
  _id: string;
  workspaceId: string;
  runId: string;
  campaignId: string;
  videoId: string;
  videoVersion: number;
  briefId: string;
  briefRevision: number;
  requirementId: string;
  requirementOrderIndex: number;
  requirementLabel: string;
  requirementRule: string;
  requirementCategory: RequirementCategory;
  requirementModality: RequirementModality;
  requirementPriority: RequirementPriority;
  requirementVerificationMode: RequirementVerificationMode;
  evaluationMode: FindingEvaluationMode;
  verdict: FindingVerdict;
  effectiveVerdict: FindingVerdict;
  confidence: FindingConfidence;
  rationale: string;
  suggestedFix: string | null;
  suggestedInsertMs: number | null;
  evidenceRefs: FindingEvidenceRef[];
  occurrenceCount: number;
  uncertaintyReasons: string[];
  conflictNotice: string | null;
  modelId: string | null;
  promptVersion: string | null;
  override: {
    verdict: FindingVerdict;
    reason: string;
    overriddenBy: string;
    overriddenAt: Date;
  } | null;
  createdAt: Date;
  updatedAt: Date;
}

const VERDICT_ENUM = ['satisfied', 'failed', 'uncertain', 'not_applicable'];

const FindingEvidenceRefSubSchema = new Schema<FindingEvidenceRef>(
  {
    evidenceId: { type: String, required: true },
    source: {
      type: String,
      enum: ['gemini_visual', 'gemini_audio', 'gemini_ocr', 'ffprobe', 'whisper'],
      required: true,
    },
    startMs: { type: Number, default: null },
    endMs: { type: Number, default: null },
    quote: { type: String, required: true },
  },
  { _id: false }
);

const FindingOverrideSubSchema = new Schema<{
  verdict: FindingOverride['verdict'];
  reason: string;
  overriddenBy: string;
  overriddenAt: Date;
}>(
  {
    verdict: { type: String, enum: VERDICT_ENUM, required: true },
    reason: { type: String, required: true },
    overriddenBy: { type: String, required: true },
    overriddenAt: { type: Date, required: true },
  },
  { _id: false }
);

const FindingSchema = new Schema<FindingDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    runId: { type: String, required: true },
    campaignId: { type: String, required: true },
    videoId: { type: String, required: true },
    videoVersion: { type: Number, required: true },
    briefId: { type: String, required: true },
    briefRevision: { type: Number, required: true },
    requirementId: { type: String, required: true },
    requirementOrderIndex: { type: Number, required: true },
    requirementLabel: { type: String, required: true },
    requirementRule: { type: String, required: true },
    requirementCategory: { type: String, required: true },
    requirementModality: { type: String, required: true },
    requirementPriority: { type: String, required: true },
    requirementVerificationMode: { type: String, required: true },
    evaluationMode: {
      type: String,
      enum: ['deterministic', 'semantic', 'manual_off_video'],
      required: true,
    },
    verdict: { type: String, enum: VERDICT_ENUM, required: true },
    effectiveVerdict: { type: String, enum: VERDICT_ENUM, required: true },
    confidence: { type: String, enum: ['high', 'medium', 'low'], required: true },
    rationale: { type: String, required: true },
    suggestedFix: { type: String, default: null },
    suggestedInsertMs: { type: Number, default: null },
    evidenceRefs: { type: [FindingEvidenceRefSubSchema], required: true, default: [] },
    occurrenceCount: { type: Number, required: true, default: 0 },
    uncertaintyReasons: { type: [String], required: true, default: [] },
    conflictNotice: { type: String, default: null },
    modelId: { type: String, default: null },
    promptVersion: { type: String, default: null },
    override: { type: FindingOverrideSubSchema, default: null },
  },
  { timestamps: true, versionKey: false, collection: 'findings' }
);

FindingSchema.index({ workspaceId: 1, runId: 1, requirementOrderIndex: 1 });
FindingSchema.index({ runId: 1, requirementId: 1 }, { unique: true });

export const FindingModel: Model<FindingDoc> =
  (mongoose.models['Finding'] as Model<FindingDoc> | undefined) ??
  mongoose.model<FindingDoc>('Finding', FindingSchema);
