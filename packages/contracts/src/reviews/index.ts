import { z } from 'zod';
import {
  AudioOutcomeSchema,
  ObservationDtoSchema,
  SpeechConflictDtoSchema,
  TranscriptSegmentDtoSchema,
} from '../evidence/index';
import { JobDtoSchema } from '../jobs/index';

export const AnalysisRunStateSchema = z.enum([
  'queued',
  'processing',
  'ready',
  'partial',
  'failed',
  'cancelled',
]);
export type AnalysisRunState = z.infer<typeof AnalysisRunStateSchema>;

export const AnalysisStepStateSchema = z.enum([
  'pending',
  'running',
  'succeeded',
  'skipped',
  'failed',
  'cancelled',
]);
export type AnalysisStepState = z.infer<typeof AnalysisStepStateSchema>;

export const QuotaStateSchema = z.enum([
  'none',
  'reserved',
  'settled',
  'released',
  'sample',
]);
export type QuotaState = z.infer<typeof QuotaStateSchema>;

export const CreateAnalysisRunInputSchema = z.object({
  briefId: z.string().trim().min(1, 'Confirmed briefId is required.'),
  isSample: z.boolean().optional(),
});
export type CreateAnalysisRunInput = z.infer<typeof CreateAnalysisRunInputSchema>;

export const ProceedPartialRunInputSchema = z.object({
  acknowledgeUncertainChecks: z.boolean().default(true),
});
export type ProceedPartialRunInput = z.infer<typeof ProceedPartialRunInputSchema>;

export const AnalysisRunDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  campaignId: z.string(),
  videoId: z.string(),
  videoVersion: z.number().int().positive(),
  briefId: z.string(),
  briefRevision: z.number().int().positive(),
  confirmedRequirementCount: z.number().int().nonnegative(),
  inputHash: z.string(),
  state: AnalysisRunStateSchema,
  stepStates: z.object({
    mediaValidation: AnalysisStepStateSchema,
    videoUnderstanding: AnalysisStepStateSchema,
    audioTranscription: AnalysisStepStateSchema,
    assessment: AnalysisStepStateSchema,
  }),
  audioOutcome: AudioOutcomeSchema.optional(),
  audioLanguage: z.string().nullable().optional(),
  videoSummary: z.string().nullable().optional(),
  coverageLimitations: z.array(z.string()).optional(),
  undetectedCues: z.array(z.string()).optional(),
  incompleteEvidenceWarnings: z.array(z.string()).optional(),
  proceedWithPartialEvidence: z.boolean().optional(),
  uncertainChecksFlagged: z.boolean().optional(),
  modelIds: z
    .object({
      videoUnderstanding: z.string().nullable(),
      audioTranscription: z.string().nullable(),
      assessment: z.string().nullable(),
    })
    .optional(),
  promptVersions: z
    .object({
      videoUnderstanding: z.string().nullable(),
      audioTranscription: z.string().nullable(),
      assessment: z.string().nullable(),
    })
    .optional(),
  attempts: z.number().int().nonnegative(),
  quotaState: QuotaStateSchema.optional(),
  isSample: z.boolean().optional(),
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AnalysisRunDto = z.infer<typeof AnalysisRunDtoSchema>;

export const AnalysisRunEvidenceCountsSchema = z.object({
  observations: z.number().int().nonnegative(),
  transcriptSegments: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative().optional(),
  unresolvedConflicts: z.number().int().nonnegative().optional(),
  findings: z.number().int().nonnegative().optional(),
});
export type AnalysisRunEvidenceCounts = z.infer<typeof AnalysisRunEvidenceCountsSchema>;

export const RunEvidenceSummarySchema = z.object({
  videoId: z.string(),
  videoVersion: z.number().int().positive(),
  originalFilename: z.string(),
  durationMs: z.number().int().nonnegative(),
  orientation: z.enum(['portrait', 'landscape', 'square']),
  audioOutcome: AudioOutcomeSchema,
  audioLanguage: z.string().nullable(),
  videoSummary: z.string().nullable(),
  coverageLimitations: z.array(z.string()),
  undetectedCues: z.array(z.string()),
  incompleteEvidenceWarnings: z.array(z.string()),
  observationCount: z.number().int().nonnegative(),
  transcriptCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  unresolvedConflictCount: z.number().int().nonnegative(),
});
export type RunEvidenceSummary = z.infer<typeof RunEvidenceSummarySchema>;

export const RunEvidenceResponseSchema = z.object({
  run: AnalysisRunDtoSchema,
  summary: RunEvidenceSummarySchema,
  observations: z.array(ObservationDtoSchema),
  transcriptSegments: z.array(TranscriptSegmentDtoSchema),
  conflicts: z.array(SpeechConflictDtoSchema),
  nextCursor: z.string().nullable(),
});
export type RunEvidenceResponse = z.infer<typeof RunEvidenceResponseSchema>;

export const ResolveSpeechConflictResponseSchema = z.object({
  conflict: SpeechConflictDtoSchema,
  unresolvedConflictCount: z.number().int().nonnegative(),
});
export type ResolveSpeechConflictResponse = z.infer<
  typeof ResolveSpeechConflictResponseSchema
>;

export const AnalysisRunResponseSchema = z.object({
  run: AnalysisRunDtoSchema,
  jobs: z.array(JobDtoSchema).optional(),
  evidenceCounts: AnalysisRunEvidenceCountsSchema.optional(),
});
export type AnalysisRunResponse = z.infer<typeof AnalysisRunResponseSchema>;

export const AnalysisRunListResponseSchema = z.object({
  items: z.array(AnalysisRunDtoSchema),
});
export type AnalysisRunListResponse = z.infer<typeof AnalysisRunListResponseSchema>;
