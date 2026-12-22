import { z } from 'zod';

export const BRIEF_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const BRIEF_MAX_PAGES = 50;
export const BRIEF_MAX_CHARS = 60_000;

export const BRIEF_ACCEPTED_EXTENSIONS = ['.pdf', '.docx', '.txt'] as const;
export const BRIEF_ACCEPTED_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
] as const;

export const BriefSourceTypeSchema = z.enum(['pdf', 'docx', 'txt', 'paste']);
export type BriefSourceType = z.infer<typeof BriefSourceTypeSchema>;

export const BriefFileTypeSchema = z.enum(['pdf', 'docx', 'txt']);
export type BriefFileType = z.infer<typeof BriefFileTypeSchema>;

export const BriefStatusSchema = z.enum(['draft', 'confirmed']);
export type BriefStatus = z.infer<typeof BriefStatusSchema>;

export const BriefParagraphSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  pageNumber: z.number().int().positive().nullable(),
});
export type BriefParagraph = z.infer<typeof BriefParagraphSchema>;

export const ExtractedBriefPreviewSchema = z.object({
  stagedUploadId: z.string().min(1),
  sourceType: BriefFileTypeSchema,
  originalFilename: z.string().min(1),
  mimeType: z.string().min(1),
  fileSizeBytes: z.number().int().positive(),
  originalText: z.string(),
  paragraphs: z.array(BriefParagraphSchema),
  pageCount: z.number().int().positive().nullable(),
  characterCount: z.number().int().nonnegative(),
  sourceHash: z.string().min(1),
  expiresAt: z.string().datetime(),
});
export type ExtractedBriefPreview = z.infer<typeof ExtractedBriefPreviewSchema>;

export const SavePasteBriefInputSchema = z.object({
  sourceType: z.literal('paste'),
  text: z
    .string()
    .max(BRIEF_MAX_CHARS, `Brief text cannot exceed ${BRIEF_MAX_CHARS.toLocaleString()} characters.`),
  originalText: z.string().max(BRIEF_MAX_CHARS).optional(),
});
export type SavePasteBriefInput = z.infer<typeof SavePasteBriefInputSchema>;

export const SaveStagedBriefInputSchema = z.object({
  sourceType: z.literal('staged_upload'),
  stagedUploadId: z.string().min(1),
  text: z
    .string()
    .max(BRIEF_MAX_CHARS, `Brief text cannot exceed ${BRIEF_MAX_CHARS.toLocaleString()} characters.`)
    .optional(),
});
export type SaveStagedBriefInput = z.infer<typeof SaveStagedBriefInputSchema>;

export const SaveBriefJsonInputSchema = z.discriminatedUnion('sourceType', [
  SavePasteBriefInputSchema,
  SaveStagedBriefInputSchema,
]);
export type SaveBriefJsonInput = z.infer<typeof SaveBriefJsonInputSchema>;

export const BriefRevisionDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  campaignId: z.string(),
  revision: z.number().int().positive(),
  sourceType: BriefSourceTypeSchema,
  originalFilename: z.string().nullable(),
  mimeType: z.string().nullable(),
  fileSizeBytes: z.number().int().nullable(),
  originalText: z.string(),
  text: z.string(),
  isEdited: z.boolean(),
  paragraphs: z.array(BriefParagraphSchema),
  pageCount: z.number().int().positive().nullable(),
  originalCharacterCount: z.number().int().nonnegative(),
  characterCount: z.number().int().nonnegative(),
  sourceHash: z.string(),
  status: BriefStatusSchema,
  requirementsRevision: z.number().int().nonnegative(),
  confirmedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type BriefRevisionDto = z.infer<typeof BriefRevisionDtoSchema>;

export const BriefResponseSchema = z.object({
  brief: BriefRevisionDtoSchema,
});
export type BriefResponse = z.infer<typeof BriefResponseSchema>;
