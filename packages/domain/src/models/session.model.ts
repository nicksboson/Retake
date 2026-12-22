import mongoose, { Schema, type Model } from 'mongoose';

export interface SessionDoc {
  _id: string;
  tokenHash: string;
  userId: string;
  workspaceId: string;
  csrfToken: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const SessionSchema = new Schema<SessionDoc>(
  {
    _id: { type: String, required: true },
    tokenHash: { type: String, required: true },
    userId: { type: String, required: true },
    workspaceId: { type: String, required: true },
    csrfToken: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false, collection: 'sessions' }
);

SessionSchema.index({ tokenHash: 1 }, { unique: true });
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SessionModel: Model<SessionDoc> =
  (mongoose.models['Session'] as Model<SessionDoc> | undefined) ??
  mongoose.model<SessionDoc>('Session', SessionSchema);
