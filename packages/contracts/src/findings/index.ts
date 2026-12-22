import { z } from 'zod';
import { ObservationSourceSchema } from '../evidence/index';
import { VideoVersionDtoSchema } from '../media/index';
import {
  RequirementCategorySchema,
  RequirementModalitySchema,
  RequirementPrioritySchema,
  RequirementVerificationModeSchema,
} from '../requirements/index';
import { AnalysisRunDtoSchema, RunEvidenceSummarySchema } from '../reviews/index';

export const FINDING_VERDICTS = [
  'satisfied',
  'failed',
  'uncertain',
  'not_applicable',
] as const;

export const FindingVerdictSchema = z.enum(FINDING_VERDICTS);
export type FindingVerdict = z.infer<typeof FindingVerdictSchema>;

export const FindingEvaluationModeSchema = z.enum([
  'deterministic',
  'semantic',
  'manual_off_video',
]);
export type FindingEvaluationMode = z.infer<typeof FindingEvaluationModeSchema>;

export const FindingConfidenceSchema = z.enum(['high', 'medium', 'low']);
export type FindingConfidence = z.infer<typeof FindingConfidenceSchema>;

export const FindingEvidenceSourceSchema = z.union([
  ObservationSourceSchema,
  z.literal('whisper'),
]);
export type FindingEvidenceSource = z.infer<typeof FindingEvidenceSourceSchema>;

export const FindingEvidenceRefSchema = z.object({
  evidenceId: z.string(),
  source: FindingEvidenceSourceSchema,
  startMs: z.number().int().nonnegative().nullable(),
  endMs: z.number().int().nonnegative().nullable(),
  quote: z.string(),
});
export type FindingEvidenceRef = z.infer<typeof FindingEvidenceRefSchema>;

export const FindingOverrideSchema = z.object({
  verdict: FindingVerdictSchema,
  reason: z.string().trim().min(1).max(1000),
  overriddenBy: z.string(),
  overriddenAt: z.string().datetime(),
});
export type FindingOverride = z.infer<typeof FindingOverrideSchema>;

export const FindingDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  runId: z.string(),
  campaignId: z.string(),
  videoId: z.string(),
  videoVersion: z.number().int().positive(),
  briefId: z.string(),
  briefRevision: z.number().int().positive(),
  requirementId: z.string(),
  requirementOrderIndex: z.number().int().nonnegative(),
  requirementLabel: z.string(),
  requirementRule: z.string(),
  requirementCategory: RequirementCategorySchema,
  requirementModality: RequirementModalitySchema,
  requirementPriority: RequirementPrioritySchema,
  requirementVerificationMode: RequirementVerificationModeSchema,
  evaluationMode: FindingEvaluationModeSchema,
  verdict: FindingVerdictSchema,
  effectiveVerdict: FindingVerdictSchema,
  confidence: FindingConfidenceSchema,
  rationale: z.string(),
  suggestedFix: z.string().nullable(),
  suggestedInsertMs: z.number().int().nonnegative().nullable(),
  evidenceRefs: z.array(FindingEvidenceRefSchema),
  occurrenceCount: z.number().int().nonnegative(),
  uncertaintyReasons: z.array(z.string()),
  conflictNotice: z.string().nullable(),
  modelId: z.string().nullable(),
  promptVersion: z.string().nullable(),
  override: FindingOverrideSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type FindingDto = z.infer<typeof FindingDtoSchema>;

export const FindingsSummarySchema = z.object({
  totalRequirements: z.number().int().nonnegative(),
  applicableCount: z.number().int().nonnegative(),
  satisfiedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  uncertainCount: z.number().int().nonnegative(),
  notApplicableCount: z.number().int().nonnegative(),
  mandatoryUnresolvedCount: z.number().int().nonnegative(),
  mandatoryFailedCount: z.number().int().nonnegative(),
  mandatoryUncertainCount: z.number().int().nonnegative(),
  overriddenCount: z.number().int().nonnegative(),
  scorePercentage: z.number().min(0).max(100).nullable(),
  hasIncompleteEvidence: z.boolean(),
  unresolvedSpeechConflicts: z.number().int().nonnegative(),
  allMandatorySatisfied: z.boolean(),
  requiresHumanReview: z.boolean(),
});
export type FindingsSummary = z.infer<typeof FindingsSummarySchema>;

export const GetRunFindingsResponseSchema = z.object({
  run: AnalysisRunDtoSchema,
  summary: FindingsSummarySchema,
  findings: z.array(FindingDtoSchema),
});
export type GetRunFindingsResponse = z.infer<typeof GetRunFindingsResponseSchema>;

export const OverrideFindingInputSchema = z.object({
  verdict: FindingVerdictSchema,
  reason: z
    .string()
    .trim()
    .min(1, 'Provide a clear reason when overriding a finding verdict.')
    .max(1000, 'Override reason must be 1,000 characters or fewer.'),
});
export type OverrideFindingInput = z.infer<typeof OverrideFindingInputSchema>;

export const OverrideFindingResponseSchema = z.object({
  finding: FindingDtoSchema,
  summary: FindingsSummarySchema,
});
export type OverrideFindingResponse = z.infer<typeof OverrideFindingResponseSchema>;

export const RunReviewMarkerDtoSchema = z.object({
  id: z.string(),
  findingId: z.string(),
  requirementId: z.string(),
  requirementLabel: z.string(),
  requirementPriority: RequirementPrioritySchema,
  evidenceId: z.string(),
  source: FindingEvidenceSourceSchema,
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  positionPercent: z.number().min(0).max(100),
  verdict: FindingVerdictSchema,
});
export type RunReviewMarkerDto = z.infer<typeof RunReviewMarkerDtoSchema>;

export const RunReviewMarkerGroupDtoSchema = z.object({
  id: z.string(),
  positionPercent: z.number().min(0).max(100),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  highestVerdict: FindingVerdictSchema,
  markerCount: z.number().int().positive(),
  findingIds: z.array(z.string()),
  markers: z.array(RunReviewMarkerDtoSchema),
});
export type RunReviewMarkerGroupDto = z.infer<typeof RunReviewMarkerGroupDtoSchema>;

export const RunReviewResponseSchema = z.object({
  run: AnalysisRunDtoSchema,
  video: VideoVersionDtoSchema,
  summary: FindingsSummarySchema,
  findings: z.array(FindingDtoSchema),
  markers: z.array(RunReviewMarkerDtoSchema),
  markerGroups: z.array(RunReviewMarkerGroupDtoSchema),
  wholeVideoFindingIds: z.array(z.string()),
  evidenceSummary: RunEvidenceSummarySchema,
});
export type RunReviewResponse = z.infer<typeof RunReviewResponseSchema>;

/**
 * Strict GPT OSS output schema for single-pass requirement assessments.
 * Explicitly excludes timestamp numbers: evidence is resolved server-side strictly by stored evidenceId.
 */
export const RawGptAssessmentItemSchema = z
  .object({
    requirementId: z.string().trim().min(1).max(100),
    verdict: FindingVerdictSchema,
    confidence: FindingConfidenceSchema,
    rationale: z.string().trim().min(1).max(1500),
    evidenceIds: z.array(z.string().trim().min(1).max(80)).max(25),
    suggestedFix: z.string().trim().max(1000).nullable(),
    notDetectedOnly: z.boolean(),
  })
  .strict();
export type RawGptAssessmentItem = z.infer<typeof RawGptAssessmentItemSchema>;

export const RawGptAssessmentBatchSchema = z
  .object({
    assessments: z.array(RawGptAssessmentItemSchema).max(200),
  })
  .strict();
export type RawGptAssessmentBatch = z.infer<typeof RawGptAssessmentBatchSchema>;

export const REQUIREMENTS_ASSESSMENT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['assessments'],
  properties: {
    assessments: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'requirementId',
          'verdict',
          'confidence',
          'rationale',
          'evidenceIds',
          'suggestedFix',
          'notDetectedOnly',
        ],
        properties: {
          requirementId: { type: 'string' },
          verdict: { type: 'string', enum: [...FINDING_VERDICTS] },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          rationale: { type: 'string' },
          evidenceIds: { type: 'array', items: { type: 'string' } },
          suggestedFix: { type: ['string', 'null'] },
          notDetectedOnly: { type: 'boolean' },
        },
      },
    },
  },
} as const;

export const RawGptChunkEvidenceCandidateSchema = z
  .object({
    requirementId: z.string().trim().min(1).max(100),
    matchedEvidenceIds: z.array(z.string().trim().min(1).max(80)).max(25),
    chunkNotes: z.string().trim().max(1000),
  })
  .strict();
export type RawGptChunkEvidenceCandidate = z.infer<typeof RawGptChunkEvidenceCandidateSchema>;

export const RawGptChunkCollectionSchema = z
  .object({
    candidates: z.array(RawGptChunkEvidenceCandidateSchema).max(200),
  })
  .strict();
export type RawGptChunkCollection = z.infer<typeof RawGptChunkCollectionSchema>;

export const ASSESSMENT_CHUNK_COLLECTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates'],
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['requirementId', 'matchedEvidenceIds', 'chunkNotes'],
        properties: {
          requirementId: { type: 'string' },
          matchedEvidenceIds: { type: 'array', items: { type: 'string' } },
          chunkNotes: { type: 'string' },
        },
      },
    },
  },
} as const;
