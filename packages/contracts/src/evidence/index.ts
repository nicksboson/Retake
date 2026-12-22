import { z } from 'zod';

export const AudioOutcomeSchema = z.enum([
  'pending',
  'transcribed',
  'silent_audio',
  'no_audio',
  'failed',
  'cancelled',
]);
export type AudioOutcome = z.infer<typeof AudioOutcomeSchema>;

export const ObservationSourceSchema = z.enum([
  'gemini_visual',
  'gemini_audio',
  'gemini_ocr',
  'ffprobe',
]);
export type ObservationSource = z.infer<typeof ObservationSourceSchema>;

export const ObservationModalitySchema = z.enum(['visual', 'audio', 'ocr', 'metadata']);
export type ObservationModality = z.infer<typeof ObservationModalitySchema>;

export const ObservationDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  runId: z.string(),
  evidenceId: z.string(),
  source: ObservationSourceSchema,
  modality: ObservationModalitySchema,
  startMs: z.number().int().nonnegative().nullable(),
  endMs: z.number().int().nonnegative().nullable(),
  content: z.string(),
  verbatimText: z.string().nullable(),
  uncertainty: z.string().nullable(),
  rawStartSec: z.number().nullable(),
  rawEndSec: z.number().nullable(),
  modelId: z.string().nullable(),
  promptVersion: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type ObservationDto = z.infer<typeof ObservationDtoSchema>;

export const TranscriptWordDtoSchema = z.object({
  word: z.string(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
});
export type TranscriptWordDto = z.infer<typeof TranscriptWordDtoSchema>;

export const TranscriptSegmentDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  runId: z.string(),
  evidenceId: z.string(),
  source: z.literal('whisper'),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  content: z.string(),
  language: z.string().nullable(),
  uncertainty: z.string().nullable(),
  noSpeechProb: z.number().nullable(),
  avgLogprob: z.number().nullable(),
  words: z.array(TranscriptWordDtoSchema),
  modelId: z.string().nullable(),
  promptVersion: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type TranscriptSegmentDto = z.infer<typeof TranscriptSegmentDtoSchema>;

export const SpeechConflictKindSchema = z.enum([
  'code_or_number_mismatch',
  'transcript_mismatch',
]);
export type SpeechConflictKind = z.infer<typeof SpeechConflictKindSchema>;

export const SpeechConflictStatusSchema = z.enum(['unresolved', 'resolved']);
export type SpeechConflictStatus = z.infer<typeof SpeechConflictStatusSchema>;

export const SpeechConflictResolutionChoiceSchema = z.enum([
  'keep_gemini',
  'keep_whisper',
  'custom',
  'both_uncertain',
]);
export type SpeechConflictResolutionChoice = z.infer<
  typeof SpeechConflictResolutionChoiceSchema
>;

export const SpeechConflictDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  runId: z.string(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  kind: SpeechConflictKindSchema,
  geminiObservationId: z.string(),
  geminiEvidenceId: z.string(),
  geminiText: z.string(),
  whisperSegmentIds: z.array(z.string()),
  whisperEvidenceIds: z.array(z.string()),
  whisperText: z.string(),
  status: SpeechConflictStatusSchema,
  resolutionChoice: SpeechConflictResolutionChoiceSchema.nullable(),
  resolvedText: z.string().nullable(),
  resolutionNote: z.string().nullable(),
  resolvedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SpeechConflictDto = z.infer<typeof SpeechConflictDtoSchema>;

export const ResolveSpeechConflictInputSchema = z.object({
  choice: SpeechConflictResolutionChoiceSchema,
  resolvedText: z.string().trim().max(1000).nullable().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});
export type ResolveSpeechConflictInput = z.infer<typeof ResolveSpeechConflictInputSchema>;

export const EvidenceTabSchema = z.enum([
  'all',
  'overview',
  'visuals',
  'speech',
  'conflicts',
]);
export type EvidenceTab = z.infer<typeof EvidenceTabSchema>;

export const EvidenceSourceFilterSchema = z.enum([
  'all',
  'gemini_visual',
  'gemini_ocr',
  'gemini_audio',
  'whisper',
  'ffprobe',
]);
export type EvidenceSourceFilter = z.infer<typeof EvidenceSourceFilterSchema>;

export const RunEvidenceQuerySchema = z.object({
  tab: EvidenceTabSchema.optional().default('overview'),
  source: EvidenceSourceFilterSchema.optional().default('all'),
  q: z.string().trim().max(200).optional(),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});
export type RunEvidenceQuery = z.infer<typeof RunEvidenceQuerySchema>;

export const RawGeminiObservationItemSchema = z.object({
  modality: z.enum(['visual', 'audio', 'ocr']),
  startSec: z.number().nullable(),
  endSec: z.number().nullable(),
  content: z.string().min(1),
  verbatimText: z.string().nullable(),
  uncertainty: z.string().nullable(),
});
export type RawGeminiObservationItem = z.infer<typeof RawGeminiObservationItemSchema>;

export const RawGeminiVideoAnalysisSchema = z.object({
  summary: z.string().min(1),
  observations: z.array(RawGeminiObservationItemSchema),
  coverageLimitations: z.array(z.string()),
  undetectedCues: z.array(z.string()),
});
export type RawGeminiVideoAnalysis = z.infer<typeof RawGeminiVideoAnalysisSchema>;

export const GEMINI_VIDEO_ANALYSIS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'observations', 'coverageLimitations', 'undetectedCues'],
  properties: {
    summary: { type: 'string' },
    observations: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'modality',
          'startSec',
          'endSec',
          'content',
          'verbatimText',
          'uncertainty',
        ],
        properties: {
          modality: { type: 'string', enum: ['visual', 'audio', 'ocr'] },
          startSec: { type: ['number', 'null'] },
          endSec: { type: ['number', 'null'] },
          content: { type: 'string' },
          verbatimText: { type: ['string', 'null'] },
          uncertainty: { type: ['string', 'null'] },
        },
      },
    },
    coverageLimitations: {
      type: 'array',
      items: { type: 'string' },
    },
    undetectedCues: {
      type: 'array',
      items: { type: 'string' },
    },
  },
} as const;
