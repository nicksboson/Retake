import { z } from 'zod';
import { BriefRevisionDtoSchema } from '../briefs/index';
import { JobDtoSchema } from '../jobs/index';

export const REQUIREMENT_CATEGORIES = [
  'spoken_claim',
  'on_screen_text',
  'visual',
  'duration',
  'prohibited',
  'subjective_direction',
  'posting_metadata',
] as const;

export const REQUIREMENT_MODALITIES = [
  'audio',
  'ocr',
  'visual',
  'metadata',
  'off_video',
  'subjective',
] as const;

export const REQUIREMENT_PRIORITIES = ['mandatory', 'recommended'] as const;

export const REQUIREMENT_VERIFICATION_MODES = [
  'deterministic',
  'semantic',
  'manual_off_video',
] as const;

export const REQUIREMENT_OPERATORS = [
  'lt',
  'lte',
  'gt',
  'gte',
  'eq',
  'neq',
  'contains',
  'excludes',
  'present',
  'absent',
  'none',
] as const;

export const REQUIREMENT_PROVENANCES = ['ai', 'ai_edited', 'human'] as const;
export const REQUIREMENT_EXPECTED_UNITS = [
  'ms',
  'seconds',
  'count',
  'currency',
  'text',
] as const;

export const RequirementCategorySchema = z.enum(REQUIREMENT_CATEGORIES);
export type RequirementCategory = z.infer<typeof RequirementCategorySchema>;

export const RequirementModalitySchema = z.enum(REQUIREMENT_MODALITIES);
export type RequirementModality = z.infer<typeof RequirementModalitySchema>;

export const RequirementPrioritySchema = z.enum(REQUIREMENT_PRIORITIES);
export type RequirementPriority = z.infer<typeof RequirementPrioritySchema>;

export const RequirementVerificationModeSchema = z.enum(REQUIREMENT_VERIFICATION_MODES);
export type RequirementVerificationMode = z.infer<typeof RequirementVerificationModeSchema>;

export const RequirementOperatorSchema = z.enum(REQUIREMENT_OPERATORS);
export type RequirementOperator = z.infer<typeof RequirementOperatorSchema>;

export const RequirementProvenanceSchema = z.enum(REQUIREMENT_PROVENANCES);
export type RequirementProvenance = z.infer<typeof RequirementProvenanceSchema>;

export const RequirementExpectedUnitSchema = z.enum(REQUIREMENT_EXPECTED_UNITS);
export type RequirementExpectedUnit = z.infer<typeof RequirementExpectedUnitSchema>;

export const RequirementVerificationWarningSchema = z.enum([
  'MISSING_QUOTE',
  'QUOTE_NOT_FOUND',
]);
export type RequirementVerificationWarning = z.infer<
  typeof RequirementVerificationWarningSchema
>;

export const RawProviderRequirementItemSchema = z.object({
  label: z.string().trim().min(1).max(120),
  rule: z.string().trim().min(1).max(1000),
  sourceQuote: z.string().trim().max(1000).nullable(),
  sourceLocator: z.string().trim().max(120).nullable(),
  category: RequirementCategorySchema,
  modality: RequirementModalitySchema,
  priority: RequirementPrioritySchema,
  verificationMode: RequirementVerificationModeSchema,
  expectedValue: z.union([z.string().max(300), z.number(), z.boolean(), z.null()]),
  expectedUnit: RequirementExpectedUnitSchema.nullable(),
  operator: RequirementOperatorSchema,
});
export type RawProviderRequirementItem = z.infer<typeof RawProviderRequirementItemSchema>;

export const RawProviderConflictSchema = z.object({
  summary: z.string().trim().min(1).max(400),
  quotes: z.array(z.string().trim().min(1).max(1000)).min(2).max(6),
  locators: z.array(z.string().trim().max(120)).max(6),
  question: z.string().trim().min(1).max(400),
});
export type RawProviderConflict = z.infer<typeof RawProviderConflictSchema>;

export const RawProviderExtractionSchema = z.object({
  requirements: z.array(RawProviderRequirementItemSchema).max(200),
  conflicts: z.array(RawProviderConflictSchema).max(50),
  openQuestions: z.array(z.string().trim().min(1).max(400)).max(50),
});
export type RawProviderExtraction = z.infer<typeof RawProviderExtractionSchema>;

/**
 * Strict JSON Schema compatible with Groq Structured Outputs (json_schema strict: true).
 * Every object sets additionalProperties: false and lists every property in required.
 */
export const REQUIREMENTS_EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['requirements', 'conflicts', 'openQuestions'],
  properties: {
    requirements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'label',
          'rule',
          'sourceQuote',
          'sourceLocator',
          'category',
          'modality',
          'priority',
          'verificationMode',
          'expectedValue',
          'expectedUnit',
          'operator',
        ],
        properties: {
          label: { type: 'string' },
          rule: { type: 'string' },
          sourceQuote: { type: ['string', 'null'] },
          sourceLocator: { type: ['string', 'null'] },
          category: { type: 'string', enum: [...REQUIREMENT_CATEGORIES] },
          modality: { type: 'string', enum: [...REQUIREMENT_MODALITIES] },
          priority: { type: 'string', enum: [...REQUIREMENT_PRIORITIES] },
          verificationMode: { type: 'string', enum: [...REQUIREMENT_VERIFICATION_MODES] },
          expectedValue: { type: ['string', 'number', 'boolean', 'null'] },
          expectedUnit: {
            type: ['string', 'null'],
            enum: [...REQUIREMENT_EXPECTED_UNITS, null],
          },
          operator: { type: 'string', enum: [...REQUIREMENT_OPERATORS] },
        },
      },
    },
    conflicts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['summary', 'quotes', 'locators', 'question'],
        properties: {
          summary: { type: 'string' },
          quotes: { type: 'array', items: { type: 'string' } },
          locators: { type: 'array', items: { type: 'string' } },
          question: { type: 'string' },
        },
      },
    },
    openQuestions: {
      type: 'array',
      items: { type: 'string' },
    },
  },
} as const;

export const RequirementDraftItemSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  label: z.string().trim().min(1, 'Requirement label is required.').max(120),
  rule: z.string().trim().min(1, 'Requirement rule is required.').max(1000),
  sourceQuote: z.string().trim().max(1000).nullable(),
  sourceLocator: z.string().trim().max(120).nullable(),
  category: RequirementCategorySchema,
  modality: RequirementModalitySchema,
  priority: RequirementPrioritySchema,
  verificationMode: RequirementVerificationModeSchema,
  expectedValue: z.union([z.string().max(300), z.number(), z.boolean(), z.null()]),
  expectedUnit: RequirementExpectedUnitSchema.nullable(),
  operator: RequirementOperatorSchema,
  provenance: RequirementProvenanceSchema.optional(),
});
export type RequirementDraftItem = z.infer<typeof RequirementDraftItemSchema>;

export const RequirementDtoSchema = z.object({
  id: z.string(),
  briefId: z.string(),
  orderIndex: z.number().int().nonnegative(),
  label: z.string(),
  rule: z.string(),
  sourceQuote: z.string().nullable(),
  sourceLocator: z.string().nullable(),
  category: RequirementCategorySchema,
  modality: RequirementModalitySchema,
  priority: RequirementPrioritySchema,
  verificationMode: RequirementVerificationModeSchema,
  expectedValue: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  expectedUnit: RequirementExpectedUnitSchema.nullable(),
  operator: RequirementOperatorSchema,
  provenance: RequirementProvenanceSchema,
  quoteVerified: z.boolean(),
  verificationWarning: RequirementVerificationWarningSchema.nullable(),
  matchedParagraphIds: z.array(z.string()),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RequirementDto = z.infer<typeof RequirementDtoSchema>;

export const BriefConflictDtoSchema = z.object({
  id: z.string(),
  summary: z.string(),
  quotes: z.array(z.string()),
  locators: z.array(z.string()),
  question: z.string(),
  status: z.enum(['unresolved', 'resolved']),
  resolutionNote: z.string().nullable(),
});
export type BriefConflictDto = z.infer<typeof BriefConflictDtoSchema>;

export const PatchRequirementsInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  requirements: z.array(RequirementDraftItemSchema).max(200),
  conflicts: z
    .array(
      z.object({
        id: z.string().min(1),
        status: z.enum(['unresolved', 'resolved']),
        resolutionNote: z.string().trim().max(500).nullable(),
      })
    )
    .optional(),
});
export type PatchRequirementsInput = z.infer<typeof PatchRequirementsInputSchema>;

export const ConfirmRequirementsInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative().optional(),
});
export type ConfirmRequirementsInput = z.infer<typeof ConfirmRequirementsInputSchema>;

export const BriefRequirementsResponseSchema = z.object({
  brief: BriefRevisionDtoSchema,
  requirements: z.array(RequirementDtoSchema),
  conflicts: z.array(BriefConflictDtoSchema),
  openQuestions: z.array(z.string()),
  latestJob: JobDtoSchema.nullable(),
});
export type BriefRequirementsResponse = z.infer<typeof BriefRequirementsResponseSchema>;
