import { z } from 'zod';

export const JobStateSchema = z.enum([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);
export type JobState = z.infer<typeof JobStateSchema>;

export const JobKindSchema = z.enum([
  'extract_requirements',
  'validate_video',
  'analyze_video',
  'transcribe_audio',
  'assess_requirements',
]);
export type JobKind = z.infer<typeof JobKindSchema>;

export const JobResourceTypeSchema = z.enum([
  'brief_revision',
  'video_version',
  'analysis_run',
]);
export type JobResourceType = z.infer<typeof JobResourceTypeSchema>;

export const JobDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  kind: JobKindSchema,
  resourceType: JobResourceTypeSchema,
  resourceId: z.string(),
  state: JobStateSchema,
  stepLabel: z.string(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  modelId: z.string().nullable(),
  promptVersion: z.string().nullable(),
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  retryable: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
});
export type JobDto = z.infer<typeof JobDtoSchema>;

export const JobResponseSchema = z.object({
  job: JobDtoSchema,
});
export type JobResponse = z.infer<typeof JobResponseSchema>;

export const EnqueueExtractionResponseSchema = z.object({
  job: JobDtoSchema,
  statusUrl: z.string(),
});
export type EnqueueExtractionResponse = z.infer<typeof EnqueueExtractionResponseSchema>;
