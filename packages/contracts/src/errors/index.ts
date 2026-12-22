import { z } from 'zod';

export const ApiErrorCodeSchema = z.enum([
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'CSRF_INVALID',
  'NOT_FOUND',
  'CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'RATE_LIMITED',
  'BRIEF_FILE_TOO_LARGE',
  'BRIEF_UNSUPPORTED_TYPE',
  'BRIEF_MIME_MISMATCH',
  'BRIEF_INVALID_ENCODING',
  'BRIEF_PDF_ENCRYPTED',
  'BRIEF_NO_TEXT',
  'BRIEF_FILE_CORRUPT',
  'BRIEF_TOO_MANY_PAGES',
  'BRIEF_TOO_LONG',
  'BRIEF_EMPTY_TEXT',
  'BRIEF_PARSE_TIMEOUT',
  'STAGED_UPLOAD_NOT_FOUND',
  'BRIEF_ALREADY_CONFIRMED',
  'REVISION_CONFLICT',
  'REQUIREMENTS_EMPTY',
  'CONFLICTS_UNRESOLVED',
  'EXTRACTION_IN_PROGRESS',
  'PROVIDER_NOT_CONFIGURED',
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_TIMEOUT',
  'PROVIDER_INVALID_OUTPUT',
  'VIDEO_FILE_TOO_LARGE',
  'VIDEO_UNSUPPORTED_FORMAT',
  'VIDEO_UPLOAD_EXPIRED',
  'VIDEO_OBJECT_MISSING',
  'VIDEO_SIZE_MISMATCH',
  'VIDEO_CHECKSUM_MISMATCH',
  'VIDEO_CORRUPT',
  'VIDEO_NO_VIDEO_STREAM',
  'VIDEO_UNSUPPORTED_CODEC',
  'VIDEO_TOO_LONG',
  'VIDEO_ALREADY_VALIDATED',
  'VIDEO_NOT_READY',
  'BRIEF_NOT_CONFIRMED',
  'MEDIA_PROCESSING_FAILED',
  'MEDIA_TIMEOUT',
  'RUN_CANCELLED',
  'RUN_NOT_READY',
  'RUN_NOT_RETRYABLE',
  'STORAGE_TOKEN_INVALID',
  'STORAGE_TOKEN_EXPIRED',
  'QUOTA_EXCEEDED',
  'PAYMENT_VERIFICATION_FAILED',
  'BILLING_NOT_CONFIGURED',
  'WEBHOOK_INVALID_SIGNATURE',
  'INTERNAL_ERROR',
]);

export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorDetailSchema = z.object({
  code: ApiErrorCodeSchema,
  message: z.string(),
  requestId: z.string(),
  retryable: z.boolean(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const ApiErrorResponseSchema = z.object({
  error: ApiErrorDetailSchema,
});

export type ApiErrorDetail = z.infer<typeof ApiErrorDetailSchema>;
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;
