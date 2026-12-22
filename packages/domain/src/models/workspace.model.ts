import { FREE_TIER_ANALYSIS_LIMIT, type PlanTier } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface WorkspaceDoc {
  _id: string;
  name: string;
  slug?: string;
  planTier: PlanTier;
  analysisLimit: number;
  analysesCompleted: number;
  analysesReserved: number;
  freeSampleUsed: number;
  upgradedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const WorkspaceSchema = new Schema<WorkspaceDoc>(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    slug: { type: String },
    planTier: {
      type: String,
      enum: ['free', 'pro'],
      required: true,
      default: 'free',
    },
    analysisLimit: {
      type: Number,
      required: true,
      default: FREE_TIER_ANALYSIS_LIMIT,
    },
    analysesCompleted: {
      type: Number,
      required: true,
      default: 0,
    },
    analysesReserved: {
      type: Number,
      required: true,
      default: 0,
    },
    freeSampleUsed: {
      type: Number,
      required: true,
      default: 0,
    },
    upgradedAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true, versionKey: false, collection: 'workspaces' }
);

WorkspaceSchema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: { slug: { $type: 'string' } },
  }
);

export const WorkspaceModel: Model<WorkspaceDoc> =
  (mongoose.models['Workspace'] as Model<WorkspaceDoc> | undefined) ??
  mongoose.model<WorkspaceDoc>('Workspace', WorkspaceSchema);
