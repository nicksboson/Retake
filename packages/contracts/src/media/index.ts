import { z } from 'zod';
import { JobDtoSchema } from '../jobs/index';

export const VIDEO_MAX_FILE_BYTES = 150 * 1024 * 1024;
export const VIDEO_MAX_DURATION_MS = 180_000;
export const VIDEO_ACCEPTED_EXTENSIONS = ['.mp4'] as const;
export const VIDEO_ACCEPTED_MIME_TYPES = ['video/mp4'] as const;

export const VideoProcessingStateSchema = z.enum([
  'pending_upload',
  'validating',
  'ready',
  'failed',
  'expired',
]);
export type VideoProcessingState = z.infer<typeof VideoProcessingStateSchema>;

export const VideoOrientationSchema = z.enum(['portrait', 'landscape', 'square']);
export type VideoOrientation = z.infer<typeof VideoOrientationSchema>;

export const InitVideoUploadInputSchema = z.object({
  filename: z.string().trim().min(1, 'Video filename is required.').max(200),
  contentType: z.string().trim().min(1).max(120),
  declaredSizeBytes: z.number().int().positive('Video file cannot be empty.'),
  expectedSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i, 'expectedSha256 must be a 64-character hex SHA-256 digest.')
    .optional(),
});
export type InitVideoUploadInput = z.infer<typeof InitVideoUploadInputSchema>;

export const CompleteVideoUploadInputSchema = z.object({
  expectedSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i, 'expectedSha256 must be a 64-character hex SHA-256 digest.')
    .optional(),
});
export type CompleteVideoUploadInput = z.infer<typeof CompleteVideoUploadInputSchema>;

export const VideoMetadataDtoSchema = z.object({
  containerFormat: z.string(),
  videoCodec: z.string(),
  audioCodec: z.string().nullable(),
  hasAudio: z.boolean(),
  durationMs: z.number().int().positive(),
  codedWidth: z.number().int().positive(),
  codedHeight: z.number().int().positive(),
  displayWidth: z.number().int().positive(),
  displayHeight: z.number().int().positive(),
  rotation: z.number().int(),
  orientation: VideoOrientationSchema,
  fps: z.number().positive().nullable(),
  bitrateBps: z.number().int().positive().nullable(),
  audioSampleRateHz: z.number().int().positive().nullable(),
  audioChannels: z.number().int().positive().nullable(),
});
export type VideoMetadataDto = z.infer<typeof VideoMetadataDtoSchema>;

export const VideoVersionDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  campaignId: z.string(),
  version: z.number().int().positive(),
  originalFilename: z.string(),
  mimeType: z.string(),
  declaredSizeBytes: z.number().int().positive(),
  actualSizeBytes: z.number().int().nullable(),
  sha256: z.string().nullable(),
  processingState: VideoProcessingStateSchema,
  failureCode: z.string().nullable(),
  failureMessage: z.string().nullable(),
  metadata: VideoMetadataDtoSchema.nullable(),
  uploadExpiresAt: z.string().datetime(),
  validatedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type VideoVersionDto = z.infer<typeof VideoVersionDtoSchema>;

export const InitVideoUploadResponseSchema = z.object({
  video: VideoVersionDtoSchema,
  upload: z.object({
    method: z.literal('PUT'),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()),
    expiresAt: z.string().datetime(),
  }),
});
export type InitVideoUploadResponse = z.infer<typeof InitVideoUploadResponseSchema>;

export const CompleteVideoUploadResponseSchema = z.object({
  video: VideoVersionDtoSchema,
  job: JobDtoSchema.nullable(),
  statusUrl: z.string().nullable(),
});
export type CompleteVideoUploadResponse = z.infer<typeof CompleteVideoUploadResponseSchema>;

export const VideoResponseSchema = z.object({
  video: VideoVersionDtoSchema,
});
export type VideoResponse = z.infer<typeof VideoResponseSchema>;

export const VideoListResponseSchema = z.object({
  items: z.array(VideoVersionDtoSchema),
});
export type VideoListResponse = z.infer<typeof VideoListResponseSchema>;

export const VideoPlaybackResponseSchema = z.object({
  videoId: z.string(),
  playbackUrl: z.string().min(1),
  expiresAt: z.string().datetime(),
  durationMs: z.number().int().positive(),
});
export type VideoPlaybackResponse = z.infer<typeof VideoPlaybackResponseSchema>;
