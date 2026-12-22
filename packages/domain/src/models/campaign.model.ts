import mongoose, { Schema, type Model } from 'mongoose';

export interface CampaignDoc {
  _id: string;
  workspaceId: string;
  ownerId: string;
  title: string;
  brandName: string | null;
  creatorName: string | null;
  creatorEmail: string | null;
  currentBriefId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const CampaignSchema = new Schema<CampaignDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    ownerId: { type: String, required: true },
    title: { type: String, required: true },
    brandName: { type: String, default: null },
    creatorName: { type: String, default: null },
    creatorEmail: { type: String, default: null },
    currentBriefId: { type: String, default: null },
  },
  { timestamps: true, versionKey: false, collection: 'campaigns' }
);

CampaignSchema.index({ workspaceId: 1, updatedAt: -1, _id: -1 });
CampaignSchema.index({ workspaceId: 1, _id: 1 });

export const CampaignModel: Model<CampaignDoc> =
  (mongoose.models['Campaign'] as Model<CampaignDoc> | undefined) ??
  mongoose.model<CampaignDoc>('Campaign', CampaignSchema);
