import { z } from 'zod';
import { BriefSourceTypeSchema, BriefStatusSchema } from '../briefs/index';

export const CreateCampaignInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Campaign title is required.')
    .max(140, 'Campaign title must be 140 characters or fewer.'),
  brandName: z
    .string()
    .trim()
    .max(120, 'Brand name must be 120 characters or fewer.')
    .optional()
    .nullable()
    .transform((value) => (value && value.length > 0 ? value : null)),
  creatorName: z
    .string()
    .trim()
    .max(120, 'Creator name must be 120 characters or fewer.')
    .optional()
    .nullable()
    .transform((value) => (value && value.length > 0 ? value : null)),
  creatorEmail: z
    .union([
      z.string().trim().email('Enter a valid creator email address.').max(254),
      z.literal(''),
      z.null(),
      z.undefined(),
    ])
    .transform((value) => (value && value.length > 0 ? value : null)),
});

export type CreateCampaignInput = z.input<typeof CreateCampaignInputSchema>;
export type ParsedCreateCampaignInput = z.output<typeof CreateCampaignInputSchema>;

export const CampaignBriefSummarySchema = z.object({
  id: z.string(),
  revision: z.number().int().positive(),
  sourceType: BriefSourceTypeSchema,
  originalFilename: z.string().nullable(),
  characterCount: z.number().int().nonnegative(),
  pageCount: z.number().int().positive().nullable(),
  isEdited: z.boolean(),
  status: BriefStatusSchema,
  requirementsRevision: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CampaignBriefSummary = z.infer<typeof CampaignBriefSummarySchema>;

export const CampaignDtoSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  ownerId: z.string(),
  title: z.string(),
  brandName: z.string().nullable(),
  creatorName: z.string().nullable(),
  creatorEmail: z.string().nullable(),
  currentBriefId: z.string().nullable(),
  currentBrief: CampaignBriefSummarySchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CampaignDto = z.infer<typeof CampaignDtoSchema>;

export const CampaignResponseSchema = z.object({
  campaign: CampaignDtoSchema,
});
export type CampaignResponse = z.infer<typeof CampaignResponseSchema>;

export const CampaignListResponseSchema = z.object({
  items: z.array(CampaignDtoSchema),
  nextCursor: z.string().nullable(),
});
export type CampaignListResponse = z.infer<typeof CampaignListResponseSchema>;
