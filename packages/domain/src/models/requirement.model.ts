import {
  REQUIREMENT_CATEGORIES,
  REQUIREMENT_EXPECTED_UNITS,
  REQUIREMENT_MODALITIES,
  REQUIREMENT_OPERATORS,
  REQUIREMENT_PRIORITIES,
  REQUIREMENT_PROVENANCES,
  REQUIREMENT_VERIFICATION_MODES,
  type RequirementCategory,
  type RequirementExpectedUnit,
  type RequirementModality,
  type RequirementOperator,
  type RequirementPriority,
  type RequirementProvenance,
  type RequirementVerificationMode,
  type RequirementVerificationWarning,
} from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface RequirementDoc {
  _id: string;
  workspaceId: string;
  campaignId: string;
  briefId: string;
  orderIndex: number;
  label: string;
  rule: string;
  sourceQuote: string | null;
  sourceLocator: string | null;
  category: RequirementCategory;
  modality: RequirementModality;
  priority: RequirementPriority;
  verificationMode: RequirementVerificationMode;
  expectedValue: string | number | boolean | null;
  expectedUnit: RequirementExpectedUnit | null;
  operator: RequirementOperator;
  provenance: RequirementProvenance;
  quoteVerified: boolean;
  verificationWarning: RequirementVerificationWarning | null;
  matchedParagraphIds: string[];
  createdAt: Date;
  updatedAt: Date;
}

const RequirementSchema = new Schema<RequirementDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    campaignId: { type: String, required: true },
    briefId: { type: String, required: true },
    orderIndex: { type: Number, required: true },
    label: { type: String, required: true },
    rule: { type: String, required: true },
    sourceQuote: { type: String, default: null },
    sourceLocator: { type: String, default: null },
    category: { type: String, enum: REQUIREMENT_CATEGORIES, required: true },
    modality: { type: String, enum: REQUIREMENT_MODALITIES, required: true },
    priority: { type: String, enum: REQUIREMENT_PRIORITIES, required: true },
    verificationMode: { type: String, enum: REQUIREMENT_VERIFICATION_MODES, required: true },
    expectedValue: { type: Schema.Types.Mixed, default: null },
    expectedUnit: {
      type: String,
      enum: [...REQUIREMENT_EXPECTED_UNITS, null],
      default: null,
    },
    operator: { type: String, enum: REQUIREMENT_OPERATORS, required: true },
    provenance: { type: String, enum: REQUIREMENT_PROVENANCES, required: true },
    quoteVerified: { type: Boolean, required: true, default: false },
    verificationWarning: {
      type: String,
      enum: ['MISSING_QUOTE', 'QUOTE_NOT_FOUND', null],
      default: null,
    },
    matchedParagraphIds: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false, collection: 'requirements' }
);

RequirementSchema.index({ workspaceId: 1, briefId: 1, orderIndex: 1 });
RequirementSchema.index({ workspaceId: 1, _id: 1 });

export const RequirementModel: Model<RequirementDoc> =
  (mongoose.models['Requirement'] as Model<RequirementDoc> | undefined) ??
  mongoose.model<RequirementDoc>('Requirement', RequirementSchema);
