import type { WorkspaceRole } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface MembershipDoc {
  _id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  createdAt: Date;
  updatedAt: Date;
}

const MembershipSchema = new Schema<MembershipDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    userId: { type: String, required: true },
    role: { type: String, enum: ['owner', 'reviewer'], required: true },
  },
  { timestamps: true, versionKey: false, collection: 'memberships' }
);

MembershipSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });
MembershipSchema.index({ userId: 1 });

export const MembershipModel: Model<MembershipDoc> =
  (mongoose.models['Membership'] as Model<MembershipDoc> | undefined) ??
  mongoose.model<MembershipDoc>('Membership', MembershipSchema);
